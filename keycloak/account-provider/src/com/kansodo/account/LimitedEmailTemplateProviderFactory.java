package com.kansodo.account;

import java.util.HashMap;
import org.keycloak.common.util.Time;
import org.keycloak.email.EmailException;
import org.keycloak.email.EmailTemplateProvider;
import org.keycloak.email.freemarker.FreeMarkerEmailTemplateProvider;
import org.keycloak.email.freemarker.FreeMarkerEmailTemplateProviderFactory;
import org.keycloak.email.freemarker.beans.EventBean;
import org.keycloak.events.Event;
import org.keycloak.events.EventType;
import org.keycloak.models.KeycloakSession;

/** Keep the standard email templates and SMTP handling; limit verification only. */
public final class LimitedEmailTemplateProviderFactory
    extends FreeMarkerEmailTemplateProviderFactory
{

    @Override
    public int order() {
        return 1;
    }

    @Override
    public EmailTemplateProvider create(KeycloakSession session) {
        return new FreeMarkerEmailTemplateProvider(session) {
            @Override
            public void sendEvent(Event event) throws EmailException {
                if (
                    "kansodo".equals(realm.getName()) &&
                    event.getType() == EventType.UPDATE_CREDENTIAL &&
                    event.getDetails() != null &&
                    "password".equals(event.getDetails().get("credential_type"))
                ) {
                    var eventAttributes = new HashMap<>(attributes);
                    eventAttributes.put("event", new EventBean(event));
                    send(
                        "eventUpdatePasswordSubject",
                        "event-update_credential.ftl",
                        eventAttributes
                    );
                    return;
                }
                super.sendEvent(event);
            }

            @Override
            public void sendVerifyEmail(
                String link,
                long expirationInMinutes
            ) throws EmailException {
                sendWithBudget(() -> super.sendVerifyEmail(link, expirationInMinutes));
            }

            @Override
            public void sendEmailUpdateConfirmation(
                String link,
                long expirationInMinutes,
                String newEmail
            ) throws EmailException {
                sendWithBudget(() ->
                    super.sendEmailUpdateConfirmation(link, expirationInMinutes, newEmail)
                );
            }

            private void sendWithBudget(EmailSend send) throws EmailException {
                if (!"kansodo".equals(realm.getName())) {
                    send.run();
                    return;
                }
                var em = VerificationEmailBudget.lockAccount(session, user);
                var decision = VerificationEmailBudget.check(em, user.getId());
                // A failed SMTP send consumes no allowance. The account lock lasts until commit.
                send.run();
                var quota = em.find(VerificationEmailQuota.class, user.getId());
                if (quota == null) {
                    quota = new VerificationEmailQuota(user.getId());
                    em.persist(quota);
                }
                quota.record(decision.recordSend(Time.currentTimeSeconds()));
                em.flush();
            }
        };
    }

    @FunctionalInterface
    private interface EmailSend {
        void run() throws EmailException;
    }
}
