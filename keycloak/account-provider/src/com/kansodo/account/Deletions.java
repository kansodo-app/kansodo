package com.kansodo.account;

import jakarta.persistence.EntityManager;
import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.Response;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import org.keycloak.common.util.Time;
import org.keycloak.connections.jpa.JpaConnectionProvider;
import org.keycloak.events.EventBuilder;
import org.keycloak.events.EventType;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.models.UserManager;

/** Private operations on Keycloak's local PostgreSQL store, in the request transaction. */
public final class Deletions {

    public record Authorization(
        UUID operation,
        String subject,
        long deadline,
        String currentPassword,
        String confirmation
    ) {}

    public record Operation(UUID operation, String subject) {}

    public record Result(UUID operation, String subject, String state) {}

    private final KeycloakSession session;
    private final RealmModel realm;
    private final EntityManager em;

    Deletions(KeycloakSession session, String secret, String role) {
        realm = session.getContext().getRealm();
        String expected = System.getenv("KANSODO_DELETION_" + role + "_SECRET");
        // Fail closed if deployment accidentally shares a credential between roles.
        for (String other : new String[] { "API", "WORKER", "MONITOR" }) {
            if (
                !other.equals(role) &&
                expected != null &&
                expected.equals(System.getenv("KANSODO_DELETION_" + other + "_SECRET"))
            ) {
                throw new WebApplicationException(403);
            }
        }
        if (
            !"kansodo".equals(realm.getName()) ||
            expected == null ||
            expected.length() < 32 ||
            secret == null ||
            !MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                secret.getBytes(StandardCharsets.UTF_8)
            )
        ) {
            throw new WebApplicationException(403);
        }
        this.session = session;
        em = session.getProvider(JpaConnectionProvider.class).getEntityManager();
    }

    private Response result(Operation op, String state) {
        return Response.ok(new Result(op.operation(), op.subject(), state))
            .header("Cache-Control", "no-store")
            .build();
    }

    // The unique insert waits for any competing first writer. Only its winner
    // may approve, and only in the transaction that created the closed row.
    private boolean reserve(Operation op) {
        return (
            em
                .createNativeQuery(
                    """
                    INSERT INTO kansodo_deletion (operation_id, realm_id, subject, state)
                    VALUES (?1, ?2, ?3, 'closed') ON CONFLICT DO NOTHING
                    """
                )
                .setParameter(1, op.operation().toString())
                .setParameter(2, realm.getId())
                .setParameter(3, op.subject())
                .executeUpdate() == 1
        );
    }

    private String lockedState(Operation op) {
        var rows = em
            .createNativeQuery(
                """
                SELECT state FROM kansodo_deletion
                WHERE operation_id = ?1 AND realm_id = ?2 AND subject = ?3 FOR UPDATE
                """,
                String.class
            )
            .setParameter(1, op.operation().toString())
            .setParameter(2, realm.getId())
            .setParameter(3, op.subject())
            .getResultList();
        return rows.isEmpty() ? "conflict" : (String) rows.get(0);
    }

    private void setState(Operation op, String state) {
        int changed = em
            .createNativeQuery(
                """
                UPDATE kansodo_deletion SET state = ?1
                WHERE operation_id = ?2 AND realm_id = ?3 AND subject = ?4
                """
            )
            .setParameter(1, state)
            .setParameter(2, op.operation().toString())
            .setParameter(3, realm.getId())
            .setParameter(4, op.subject())
            .executeUpdate();
        if (changed != 1) throw new IllegalStateException("Missing deletion operation");
    }

    Response authorize(Authorization input, Supplier<Response> verifyPassword) {
        long now = Time.currentTimeSeconds();
        if (input.operation() == null || input.deadline() < now || input.deadline() > now + 60) {
            throw new WebApplicationException(400);
        }
        var op = new Operation(input.operation(), input.subject());
        if (!reserve(op)) return result(op, lockedState(op));
        var error = verifyPassword.get();
        if (error != null) return result(op, error.getStatus() == 429 ? "limited" : "rejected");
        if (Time.currentTimeSeconds() > input.deadline()) return result(op, "closed");
        setState(op, "approved");
        return result(op, "approved");
    }

    Response acknowledge(List<Operation> events) {
        if (events == null || events.isEmpty() || events.size() > 50) {
            throw new WebApplicationException(400);
        }
        for (Operation op : events) {
            if (
                op == null ||
                op.operation() == null ||
                op.subject() == null ||
                op.subject().isBlank()
            ) {
                throw new WebApplicationException(400);
            }
            em.createNativeQuery(
                """
                DELETE FROM kansodo_removal_event
                WHERE event_id = ?1 AND realm_id = ?2 AND subject = ?3
                """
            )
                .setParameter(1, op.operation())
                .setParameter(2, realm.getId())
                .setParameter(3, op.subject())
                .executeUpdate();
        }
        return Response.ok(Map.of("state", "acknowledged"))
            .header("Cache-Control", "no-store")
            .build();
    }

    Response handle(String action, Operation op) {
        if ("events".equals(action)) return events();
        if (
            op == null || op.operation() == null || op.subject() == null || op.subject().isBlank()
        ) {
            throw new WebApplicationException(400);
        }
        if ("close".equals(action)) reserve(op);
        boolean verifyOnly = "absence".equals(action);
        String state = verifyOnly ? "present" : lockedState(op);
        if ("conflict".equals(state)) return result(op, state);

        // Check the exact local subject, independently of enabled state or session validity.
        boolean present = !em
            .createNativeQuery(
                """
                SELECT id FROM user_entity WHERE realm_id = ?1 AND id = ?2 FOR UPDATE
                """
            )
            .setParameter(1, realm.getId())
            .setParameter(2, op.subject())
            .getResultList()
            .isEmpty();
        if (!present) return result(op, "absent");
        if ("completed".equals(state)) return result(op, "conflict");
        if (!"complete".equals(action) || !"approved".equals(state)) return result(op, state);

        var user = session.users().getUserById(realm, op.subject());
        if (
            user == null ||
            !op.subject().equals(user.getId()) ||
            !new UserManager(session).removeUser(realm, user)
        ) {
            throw new WebApplicationException(503);
        }
        em.flush();
        setState(op, "completed");
        new EventBuilder(realm, session, session.getContext().getConnection())
            .event(EventType.DELETE_ACCOUNT)
            .user(op.subject())
            .success();
        return result(op, "completed");
    }

    private Response events() {
        // Move each claimed batch behind other due events even if the monitor
        // crashes or cannot acknowledge it. Only an acknowledgment removes rows.
        var rows = em
            .createNativeQuery(
                """
                WITH due AS (
                    SELECT event_id FROM kansodo_removal_event
                    WHERE realm_id = ?1 AND next_attempt_at <= now()
                    ORDER BY next_attempt_at, event_id LIMIT 50 FOR UPDATE SKIP LOCKED
                )
                UPDATE kansodo_removal_event e SET next_attempt_at = now() + interval '30 seconds'
                FROM due WHERE e.event_id = due.event_id
                RETURNING e.event_id, e.subject, cast(extract(epoch from e.created_at) as bigint)
                """,
                Object[].class
            )
            .setParameter(1, realm.getId())
            .getResultList();
        var events = new java.util.ArrayList<Map<String, String>>();
        for (Object row : rows) {
            Object[] values = (Object[]) row;
            events.add(
                Map.of(
                    "operation",
                    values[0].toString(),
                    "subject",
                    values[1].toString(),
                    "created",
                    values[2].toString()
                )
            );
        }
        return Response.ok(events).header("Cache-Control", "no-store").build();
    }
}
