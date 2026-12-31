import ipaddress
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


def write_key(path, key):
    payload = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    # Set permissions before writing private material, including on first creation.
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "wb") as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(payload)


def make_ca(key, subject, now):
    return (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(key.public_key()), critical=False
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=None,
                decipher_only=None,
            ),
            critical=True,
        )
        .sign(key, hashes.SHA256())
    )


def public_key_bytes(key):
    return key.public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )


def can_reuse_certificate(cert_path, key_path, ca_cert, alternative_name, now):
    if not cert_path.exists() or not key_path.exists():
        return False
    try:
        cert = x509.load_pem_x509_certificate(cert_path.read_bytes())
        key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
        cert.verify_directly_issued_by(ca_cert)
        names = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        cert.extensions.get_extension_for_class(x509.AuthorityKeyIdentifier)
        return (
            alternative_name in names
            and cert.not_valid_before_utc <= now
            and cert.not_valid_after_utc > now + timedelta(days=7)
            and public_key_bytes(cert.public_key()) == public_key_bytes(key.public_key())
        )
    except ValueError, TypeError, InvalidSignature, x509.ExtensionNotFound:
        return False


def load_or_create_ca(ca_dir: Path, now: datetime):
    ca_key_path, ca_cert_path = ca_dir / "root.key", ca_dir / "root.crt"

    if ca_key_path.exists() and ca_cert_path.exists():
        ca_key_path.chmod(0o600)
        ca_key = serialization.load_pem_private_key(ca_key_path.read_bytes(), password=None)
        ca_cert = x509.load_pem_x509_certificate(ca_cert_path.read_bytes())
        if public_key_bytes(ca_key.public_key()) != public_key_bytes(ca_cert.public_key()):
            raise ValueError("Local CA key and certificate do not match; restore the CA volume.")
        if ca_cert.not_valid_after_utc <= now + timedelta(days=365):
            raise ValueError(
                "The local CA needs renewal; install its replacement on client devices."
            )
    elif ca_key_path.exists() or ca_cert_path.exists():
        raise ValueError("Local CA files are incomplete; restore the CA volume before continuing.")
    else:
        ca_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        subject = x509.Name(
            [x509.NameAttribute(NameOID.COMMON_NAME, "Kansodo Local Development CA")]
        )
        ca_cert = make_ca(ca_key, subject, now)
        write_key(ca_key_path, ca_key)
        ca_cert_path.write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))

    return ca_key, ca_cert


def make_server_certificate(key, host, alternative_name, ca_key, ca_cert, now):
    return (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)]))
        .issuer_name(ca_cert.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(x509.SubjectAlternativeName([alternative_name]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
            critical=False,
        )
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=None,
                decipher_only=None,
            ),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )


def generate():
    host = os.environ["KANSODO_HOST"]
    now = datetime.now(UTC)
    ca_dir = Path(os.getenv("KANSODO_CA_DIR", "/ca"))
    cert_dir = Path(os.getenv("KANSODO_CERT_DIR", "/certs"))
    ca_dir.mkdir(parents=True, exist_ok=True)
    cert_dir.mkdir(parents=True, exist_ok=True)
    ca_key, ca_cert = load_or_create_ca(ca_dir, now)

    try:
        alternative_name = x509.IPAddress(ipaddress.ip_address(host))
    except ValueError:
        alternative_name = x509.DNSName(host)

    cert_path, key_path = cert_dir / "server.crt", cert_dir / "server.key"
    if key_path.exists():
        key_path.chmod(0o600)
    if not can_reuse_certificate(cert_path, key_path, ca_cert, alternative_name, now):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        certificate = make_server_certificate(key, host, alternative_name, ca_key, ca_cert, now)
        write_key(key_path, key)
        cert_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    (cert_dir / "root.crt").write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))
    print(f"Local HTTPS certificate ready for {host}.")
    print(f"CA SHA256: {ca_cert.fingerprint(hashes.SHA256()).hex()}")


if __name__ == "__main__":
    generate()
