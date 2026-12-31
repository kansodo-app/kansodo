package com.kansodo.account;

import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.Provider;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.MessageFormat;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.keycloak.authentication.actiontoken.updateemail.UpdateEmailActionToken;
import org.keycloak.authentication.requiredactions.UpdateEmail;
import org.keycloak.common.util.Time;
import org.keycloak.device.DeviceActivityManager;
import org.keycloak.email.EmailException;
import org.keycloak.email.EmailTemplateProvider;
import org.keycloak.events.Details;
import org.keycloak.events.Errors;
import org.keycloak.events.EventBuilder;
import org.keycloak.events.EventType;
import org.keycloak.models.AccountRoles;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.ModelException;
import org.keycloak.models.UserCredentialModel;
import org.keycloak.models.UserModel;
import org.keycloak.models.UserSessionModel;
import org.keycloak.services.Urls;
import org.keycloak.services.managers.AppAuthManager;
import org.keycloak.services.managers.AuthenticationManager;
import org.keycloak.services.managers.AuthenticationManager.AuthResult;
import org.keycloak.services.managers.BruteForceProtector;
import org.keycloak.storage.ReadOnlyException;
import org.keycloak.theme.Theme;
import org.keycloak.userprofile.EventAuditingAttributeChangeListener;
import org.keycloak.userprofile.UserProfileContext;
import org.keycloak.userprofile.UserProfileProvider;
import org.keycloak.userprofile.ValidationException;

/** Account self-service and the separately authenticated reminder recipient lookup. */
@Provider
public final class AccountResource {

    private static final Map<String, String> PROFILE_FIELDS = Map.of(
        "first_name",
        UserModel.FIRST_NAME,
        "last_name",
        UserModel.LAST_NAME
    );

    private final KeycloakSession session;

    public AccountResource(KeycloakSession session) {
        this.session = session;
    }

    public record PasswordChange(String currentPassword, String newPassword) {}

    public record EmailChange(String currentPassword, String email) {}

    public record Profile(String first_name, String last_name, String email) {}

    public record SessionInfo(
        String id,
        String browser,
        String device,
        String ipAddress,
        int started,
        int lastAccess,
        boolean current
    ) {}

    public record ReminderRequest(String owner) {}

    /** Worker-only. Never expose the pending email or grant user management access. */
    @POST
    @Path("reminder-recipient")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Response reminderRecipient(
        @HeaderParam("Authorization") String authorization,
        ReminderRequest request
    ) {
        var secret = System.getenv("KANSODO_REMINDER_CLIENT_SECRET");
        var realm = session.getContext().getRealm();
        if (
            !"kansodo".equals(realm.getName()) ||
            secret == null ||
            secret.length() < 32 ||
            authorization == null ||
            !MessageDigest.isEqual(
                ("Bearer " + secret).getBytes(StandardCharsets.UTF_8),
                authorization.getBytes(StandardCharsets.UTF_8)
            )
        ) {
            return error(403, "Access denied.");
        }
        if (request == null || request.owner() == null || request.owner().isBlank()) {
            return error(400, "Missing account.");
        }
        var user = session.users().getUserById(realm, request.owner());
        if (
            user == null ||
            !user.isEnabled() ||
            !user.isEmailVerified() ||
            user.getEmail() == null ||
            user.getEmail().isBlank()
        ) {
            return noContent();
        }
        return Response.ok(Map.of("email", user.getEmail()))
            .header("Cache-Control", "no-store")
            .build();
    }

    @GET
    @Path("active")
    @Produces(MediaType.APPLICATION_JSON)
    public Response active() {
        authenticate();
        return noContent();
    }

    private void requireProfileRole(AuthResult auth, boolean writing) {
        var access = auth.token().getResourceAccess("account");
        if (
            access == null ||
            !(
                access.isUserInRole(AccountRoles.MANAGE_ACCOUNT) ||
                (!writing && access.isUserInRole(AccountRoles.VIEW_PROFILE))
            )
        ) {
            throw new WebApplicationException(
                error(403, "We couldn't update your account right now.")
            );
        }
    }

    private Response profileResponse(UserModel user) {
        return Response.ok(
            new Profile(
                Objects.toString(user.getFirstName(), ""),
                Objects.toString(user.getLastName(), ""),
                Objects.toString(user.getEmail(), "")
            )
        )
            .header("Cache-Control", "no-store")
            .build();
    }

    @GET
    @Path("profile")
    @Produces(MediaType.APPLICATION_JSON)
    public Response profile() {
        var auth = authenticate();
        requireProfileRole(auth, false);
        return profileResponse(auth.user());
    }

    @PATCH
    @Path("profile")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Response updateProfile(Map<String, String> input) {
        var auth = authenticate();
        requireProfileRole(auth, true);
        if (
            input == null ||
            !PROFILE_FIELDS.keySet().containsAll(input.keySet()) ||
            input.values().stream().anyMatch(Objects::isNull)
        ) {
            return error(400, "We couldn't save your profile. Check your details and try again.");
        }
        var provider = session.getProvider(UserProfileProvider.class);
        // Use the same ACCOUNT validation and auditing as Keycloak's account API.
        // Seed the current representation so omitted names and attributes survive.
        var current = provider.create(UserProfileContext.ACCOUNT, auth.user()).toRepresentation();
        var attributes = new HashMap<String, Object>(current.getRawAttributes());
        for (var entry : input.entrySet()) {
            var name = entry.getValue().trim();
            if (name.length() > 255) {
                return error(400, "Names must be 255 characters or fewer.");
            }
            attributes.put(PROFILE_FIELDS.get(entry.getKey()), List.of(name));
        }
        var profile = provider.create(UserProfileContext.ACCOUNT, attributes, auth.user());
        var event = event(auth, EventType.UPDATE_PROFILE).detail(
            Details.CONTEXT,
            UserProfileContext.ACCOUNT.name()
        );
        try {
            // Preserve attributes outside the editable account representation too.
            profile.update(false, new EventAuditingAttributeChangeListener(profile, event));
            event.success();
        } catch (ValidationException exception) {
            event.error(Errors.INVALID_INPUT);
            return error(400, "We couldn't save your profile. Check your details and try again.");
        } catch (ReadOnlyException exception) {
            event.error(Errors.NOT_ALLOWED);
            return error(400, "Your profile is read-only.");
        }
        return profileResponse(auth.user());
    }

    @GET
    @Path("sessions")
    @Produces(MediaType.APPLICATION_JSON)
    public Response sessions() {
        var auth = authenticate();
        var realm = session.getContext().getRealm();
        var sessions = session
            .sessions()
            .getUserSessionsStream(realm, auth.user())
            .map(s -> {
                var device = DeviceActivityManager.getCurrentDevice(s);
                return new SessionInfo(
                    s.getId(),
                    device == null ? "Unknown browser" : device.getBrowser(),
                    device == null ? "Unknown device" : device.getOs(),
                    s.getIpAddress(),
                    s.getStarted(),
                    s.getLastSessionRefresh(),
                    s.getId().equals(auth.session().getId())
                );
            })
            .toList();
        return Response.ok(sessions).header("Cache-Control", "no-store").build();
    }

    private List<UserSessionModel> userSessions(AuthResult auth) {
        var realm = session.getContext().getRealm();
        return Stream.concat(
            session.sessions().getUserSessionsStream(realm, auth.user()),
            session.sessions().getOfflineUserSessionsStream(realm, auth.user())
        ).toList();
    }

    private void logout(AuthResult auth, UserSessionModel target) {
        AuthenticationManager.backchannelLogout(session, target, true);
        event(auth, EventType.LOGOUT).session(target).success();
    }

    @DELETE
    @Path("sessions")
    @Produces(MediaType.APPLICATION_JSON)
    public Response logoutOthers() {
        var auth = authenticate();
        userSessions(auth)
            .stream()
            .filter(s -> !s.getId().equals(auth.session().getId()))
            .forEach(s -> logout(auth, s));
        return noContent();
    }

    @DELETE
    @Path("sessions/{id}")
    @Produces(MediaType.APPLICATION_JSON)
    public Response logoutSession(@PathParam("id") String id) {
        var auth = authenticate();
        if (id.equals(auth.session().getId())) return error(
            400,
            "Use Sign out for your current session."
        );
        var targets = userSessions(auth)
            .stream()
            .filter(s -> s.getId().equals(id))
            .toList();
        if (targets.isEmpty()) return error(404, "That session is no longer active.");
        targets.forEach(s -> logout(auth, s));
        return noContent();
    }

    @POST
    @Path("deletion/authorize")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Response authorizeDeletion(
        @HeaderParam("X-Kansodo-Service") String secret,
        Deletions.Authorization input
    ) {
        var deletions = new Deletions(session, secret, "API");
        var auth = authenticate();
        if (
            input == null ||
            !"DELETE".equals(input.confirmation()) ||
            !auth.user().getId().equals(input.subject())
        ) {
            return error(400, "Invalid deletion request.");
        }
        return deletions.authorize(input, () -> {
            var event = event(auth, EventType.DELETE_ACCOUNT);
            return verifyPassword(auth, input.currentPassword(), event);
        });
    }

    @POST
    @Path("deletion/ack")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Response acknowledgeRemovals(
        @HeaderParam("X-Kansodo-Service") String secret,
        List<Deletions.Operation> events
    ) {
        return new Deletions(session, secret, "MONITOR").acknowledge(events);
    }

    @POST
    @Path("deletion/{action}")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Response recoverDeletion(
        @HeaderParam("X-Kansodo-Service") String secret,
        @PathParam("action") String action,
        Deletions.Operation input
    ) {
        String role = switch (action) {
            case "events" -> "MONITOR";
            case "approval" -> "API";
            case "close", "status", "complete", "absence" -> "WORKER";
            default -> throw new WebApplicationException(404);
        };
        return new Deletions(session, secret, role).handle(action, input);
    }

    private static Response noContent() {
        return Response.noContent().header("Cache-Control", "no-store").build();
    }

    private Response error(int status, String detail) {
        return Response.status(status)
            .type(MediaType.APPLICATION_JSON_TYPE)
            .header("Cache-Control", "no-store")
            .entity(Map.of("detail", detail))
            .build();
    }

    private AuthResult authenticate() {
        if (!"kansodo".equals(session.getContext().getRealm().getName())) {
            throw new WebApplicationException(error(404, "Not found."));
        }
        var auth = new AppAuthManager.BearerTokenAuthenticator(session)
            .setAudience(System.getenv().getOrDefault("KEYCLOAK_AUDIENCE", "kansodo-api"))
            .authenticate();
        if (auth == null || auth.session() == null || !auth.user().isEnabled()) {
            throw new WebApplicationException(error(401, "Please sign in again."));
        }
        if (
            !System.getenv()
                .getOrDefault("KANSODO_WEB_CLIENT_ID", "kansodo-web")
                .equals(auth.token().getIssuedFor())
        ) {
            throw new WebApplicationException(error(403, "This client cannot update accounts."));
        }
        return auth;
    }

    private EventBuilder event(AuthResult auth, EventType type) {
        return new EventBuilder(
            session.getContext().getRealm(),
            session,
            session.getContext().getConnection()
        )
            .event(type)
            .client(auth.token().getIssuedFor())
            .user(auth.user())
            .session(auth.session());
    }

    private Response verifyPassword(AuthResult auth, String password, EventBuilder event) {
        if (password == null || password.isEmpty() || password.length() > 1024) {
            return error(400, "Enter your current password.");
        }
        var realm = session.getContext().getRealm();
        var protector = session.getProvider(BruteForceProtector.class);
        if (
            realm.isBruteForceProtected() &&
            (protector.isTemporarilyDisabled(session, realm, auth.user()) ||
                protector.isPermanentlyLockedOut(session, realm, auth.user()))
        ) {
            return error(429, "Too many attempts. Please wait before trying again.");
        }
        if (!auth.user().credentialManager().isValid(UserCredentialModel.password(password))) {
            if (realm.isBruteForceProtected()) {
                protector.failedLogin(
                    realm,
                    auth.user(),
                    session.getContext().getConnection(),
                    session.getContext().getUri(),
                    Set.of("password")
                );
            }
            event.error(Errors.INVALID_USER_CREDENTIALS);
            return error(400, "Your current password is incorrect.");
        }
        return null;
    }

    private Response complete(AuthResult auth, EventBuilder event) {
        var realm = session.getContext().getRealm();
        if (realm.isBruteForceProtected()) {
            session
                .getProvider(BruteForceProtector.class)
                .successfulLogin(
                    realm,
                    auth.user(),
                    session.getContext().getConnection(),
                    session.getContext().getUri(),
                    Set.of("password")
                );
        }
        event.success();
        return noContent();
    }

    private String message(String key, Object[] parameters, String fallback) {
        try {
            var template = session
                .theme()
                .getTheme(Theme.Type.LOGIN)
                .getMessages(Locale.ENGLISH)
                .getProperty(key);
            if (template != null) return MessageFormat.format(template, parameters);
        } catch (java.io.IOException ignored) {
            // Never return internal provider errors or request details.
        }
        return fallback;
    }

    @POST
    @Path("password")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Response changePassword(PasswordChange input) {
        var auth = authenticate();
        var event = event(auth, EventType.UPDATE_CREDENTIAL).detail("credential_type", "password");
        if (
            input == null ||
            input.newPassword() == null ||
            input.newPassword().isEmpty() ||
            input.newPassword().length() > 1024
        ) {
            return error(400, "Enter a new password.");
        }
        var invalid = verifyPassword(auth, input.currentPassword(), event);
        if (invalid != null) return invalid;
        try {
            if (
                !auth
                    .user()
                    .credentialManager()
                    .updateCredential(UserCredentialModel.password(input.newPassword(), false))
            ) {
                return error(400, "We couldn't change your password.");
            }
        } catch (ModelException exception) {
            event.error(Errors.PASSWORD_REJECTED);
            return error(
                400,
                message(
                    exception.getMessage(),
                    exception.getParameters(),
                    "Your new password doesn't meet the password requirements."
                )
            );
        }
        auth.user().removeRequiredAction(UserModel.RequiredAction.UPDATE_PASSWORD);
        // Include the current session and offline grants; a stolen current token
        // must stop working too. Materialize the streams before logout removes them.
        userSessions(auth).forEach(s -> logout(auth, s));
        return complete(auth, event);
    }

    @POST
    @Path("email")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public Response changeEmail(EmailChange input) {
        var auth = authenticate();
        var event = event(auth, EventType.SEND_VERIFY_EMAIL);
        if (
            input == null ||
            input.email() == null ||
            input.email().isBlank() ||
            input.email().length() > 254
        ) {
            return error(400, "Enter a valid email address.");
        }
        var invalid = verifyPassword(auth, input.currentPassword(), event);
        if (invalid != null) return invalid;
        var realm = session.getContext().getRealm();
        // Serialize pending changes and verification sends for this account.
        VerificationEmailBudget.lockAccount(session, auth.user());
        try {
            var profile = UpdateEmail.validateEmailUpdate(
                session,
                auth.user(),
                input.email().trim()
            );
            if (profile.getAttributes().isReadOnly(UserModel.EMAIL)) {
                return error(403, "Your email address is read-only.");
            }
            var newEmail = profile.getAttributes().getFirst(UserModel.EMAIL);
            if (newEmail.equalsIgnoreCase(auth.user().getEmail())) {
                return error(400, "Enter a different email address.");
            }
            int validity = realm.getActionTokenGeneratedByUserLifespan(
                UpdateEmailActionToken.TOKEN_TYPE
            );
            var token = new UpdateEmailActionToken(
                auth.user().getId(),
                Math.toIntExact(Time.currentTimeSeconds() + validity),
                auth.user().getEmail(),
                newEmail,
                auth.token().getIssuedFor()
            );
            var uri = session.getContext().getUri();
            // This API request has no browser authentication tab to bind the link to.
            var link = Urls.actionTokenBuilder(
                uri.getBaseUri(),
                token.serialize(session, realm, uri),
                auth.token().getIssuedFor(),
                "",
                null
            )
                .replaceQueryParam("tab_id")
                .build(realm.getName())
                .toString();
            session
                .getProvider(EmailTemplateProvider.class)
                .setRealm(realm)
                .setUser(auth.user())
                .sendEmailUpdateConfirmation(link, TimeUnit.SECONDS.toMinutes(validity), newEmail);
            // Keycloak's single-use action-token handler validates this pending address,
            // rechecks uniqueness, and only then updates and verifies the email.
            auth.user().setSingleAttribute(UserModel.EMAIL_PENDING, newEmail);
            event.detail(Details.EMAIL, newEmail);
        } catch (EmailException exception) {
            event.error(Errors.EMAIL_SEND_FAILED);
            return error(503, "We couldn't send the confirmation email. Please try again.");
        } catch (ValidationException exception) {
            for (var validation : exception.getErrors()) {
                if (
                    Set.of("emailExistsMessage", "usernameExistsMessage").contains(
                        validation.getMessage()
                    )
                ) {
                    return error(409, "That email address is already in use.");
                }
            }
            return error(400, "Enter a valid email address.");
        }
        return complete(auth, event);
    }
}
