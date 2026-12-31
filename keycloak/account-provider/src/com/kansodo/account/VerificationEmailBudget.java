package com.kansodo.account;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import org.keycloak.common.util.Time;
import org.keycloak.connections.jpa.JpaConnectionProvider;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.UserModel;
import org.keycloak.models.jpa.entities.UserEntity;

public final class VerificationEmailBudget {

    private VerificationEmailBudget() {}

    /** Lock the persistent account row so first sends and concurrent requests serialize. */
    public static EntityManager lockAccount(KeycloakSession session, UserModel user) {
        var em = session.getProvider(JpaConnectionProvider.class).getEntityManager();
        em.flush(); // A newly registered account must exist before it can be locked.
        if (em.find(UserEntity.class, user.getId(), LockModeType.PESSIMISTIC_WRITE) == null) {
            throw new IllegalStateException("Verification email requires a local account");
        }
        return em;
    }

    public static VerificationEmailWindow.Decision check(EntityManager em, String userId) {
        var quota = em.find(VerificationEmailQuota.class, userId);
        var decision = VerificationEmailWindow.assess(
            quota == null ? java.util.List.of() : quota.history(),
            Time.currentTimeSeconds()
        );
        if (!decision.allowed()) throw new VerificationEmailLimit(decision);
        return decision;
    }
}
