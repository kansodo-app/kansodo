import runpy
import shutil
import stat
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

gateway = runpy.run_path(str(Path(__file__).resolve().parents[1] / "generate.py"))


def configure_paths(root, monkeypatch):
    ca_dir, cert_dir = root / "ca", root / "certs"
    monkeypatch.setenv("KANSODO_HOST", "localhost")
    monkeypatch.setenv("KANSODO_CA_DIR", str(ca_dir))
    monkeypatch.setenv("KANSODO_CERT_DIR", str(cert_dir))
    return ca_dir, cert_dir


@pytest.fixture(scope="module")
def initial_certificates(tmp_path_factory):
    root = tmp_path_factory.mktemp("initial")
    with pytest.MonkeyPatch.context() as patch:
        configure_paths(root, patch)
        gateway["generate"]()
    return root


@pytest.fixture
def certificate_paths(initial_certificates, tmp_path, monkeypatch):
    # Exercise real key generation once, then mutate independent copies.
    root = shutil.copytree(initial_certificates, tmp_path / "local")
    return configure_paths(root, monkeypatch)


@pytest.fixture(scope="module")
def other_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.mark.parametrize("existing", [False, True])
def test_private_keys_are_owner_only_even_when_replacing_permissive_files(
    tmp_path, existing, other_key
):
    path = tmp_path / "server.key"
    if existing:
        path.write_text("old key")
        path.chmod(0o644)
    gateway["write_key"](path, other_key)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    saved = serialization.load_pem_private_key(path.read_bytes(), password=None)
    assert saved.private_numbers() == other_key.private_numbers()


def test_mismatched_ca_files_fail_without_replacing_the_trusted_certificate(
    certificate_paths, other_key
):
    ca_dir, _ = certificate_paths
    ca_path = ca_dir / "root.crt"
    original = ca_path.read_bytes()
    gateway["write_key"](ca_dir / "root.key", other_key)
    with pytest.raises(ValueError, match="key and certificate do not match"):
        gateway["generate"]()
    assert ca_path.read_bytes() == original


def test_https_certificate_reuse_tracks_the_current_ca_and_private_key(
    tmp_path, monkeypatch, certificate_paths
):
    ca_dir, cert_dir = certificate_paths
    generate = gateway["generate"]
    cert_path, key_path = cert_dir / "server.crt", cert_dir / "server.key"
    original = cert_path.read_bytes()
    generate()
    assert cert_path.read_bytes() == original
    assert key_path.stat().st_mode & 0o777 == 0o600
    assert (ca_dir / "root.key").stat().st_mode & 0o777 == 0o600

    # Restoring/replacing only the CA volume must not leave an untrusted leaf in use.
    monkeypatch.setenv("KANSODO_CA_DIR", str(tmp_path / "replacement-ca"))
    generate()
    ca = x509.load_pem_x509_certificate((cert_dir / "root.crt").read_bytes())
    leaf = x509.load_pem_x509_certificate(cert_path.read_bytes())
    leaf.verify_directly_issued_by(ca)
    assert cert_path.read_bytes() != original

    # A mismatched restored server key must also trigger regeneration.
    key_path.write_bytes((tmp_path / "replacement-ca/root.key").read_bytes())
    generate()
    key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    leaf = x509.load_pem_x509_certificate(cert_path.read_bytes())
    leaf.verify_directly_issued_by(ca)
    assert leaf.public_key().public_numbers() == key.public_key().public_numbers()


@pytest.mark.parametrize("orphan", ["root.key", "root.crt"])
def test_incomplete_ca_is_preserved_for_recovery(tmp_path, monkeypatch, orphan):
    ca_dir, cert_dir = configure_paths(tmp_path, monkeypatch)
    ca_dir.mkdir()
    path = ca_dir / orphan
    path.write_bytes(b"Restored CA material")
    generate = gateway["generate"]
    with pytest.raises(ValueError, match="Local CA files are incomplete"):
        generate()
    assert path.read_bytes() == b"Restored CA material"
    assert not (cert_dir / "server.crt").exists()


def test_expiring_ca_is_rejected_without_replacing_trusted_material(certificate_paths):
    ca_dir, cert_dir = certificate_paths
    key = serialization.load_pem_private_key((ca_dir / "root.key").read_bytes(), password=None)
    ca = x509.load_pem_x509_certificate((ca_dir / "root.crt").read_bytes())
    expiring = gateway["make_ca"](key, ca.subject, datetime.now(UTC) - timedelta(days=3300))
    (ca_dir / "root.crt").write_bytes(expiring.public_bytes(serialization.Encoding.PEM))
    originals = {
        path: path.read_bytes()
        for path in [
            ca_dir / "root.key",
            ca_dir / "root.crt",
            cert_dir / "server.crt",
        ]
    }
    with pytest.raises(ValueError, match="The local CA needs renewal"):
        gateway["generate"]()
    assert {path: path.read_bytes() for path in originals} == originals


def test_server_certificate_tracks_host_and_renewal_boundary(certificate_paths, monkeypatch):
    ca_dir, cert_dir = certificate_paths
    ca_bytes = (ca_dir / "root.crt").read_bytes()
    original_leaf = (cert_dir / "server.crt").read_bytes()
    monkeypatch.setenv("KANSODO_HOST", "127.0.0.1")
    gateway["generate"]()
    leaf = x509.load_pem_x509_certificate((cert_dir / "server.crt").read_bytes())
    ca = x509.load_pem_x509_certificate(ca_bytes)
    leaf.verify_directly_issued_by(ca)
    assert (ca_dir / "root.crt").read_bytes() == ca_bytes
    assert (cert_dir / "server.crt").read_bytes() != original_leaf
    names = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert [str(name.value) for name in names] == ["127.0.0.1"]
    renewal = leaf.not_valid_after_utc - timedelta(days=7)
    args = (cert_dir / "server.crt", cert_dir / "server.key", ca, names[0])
    assert gateway["can_reuse_certificate"](*args, renewal - timedelta(seconds=1))
    assert not gateway["can_reuse_certificate"](*args, renewal)
