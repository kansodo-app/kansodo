package com.kansodo.account;

import java.util.List;
import org.keycloak.Config;
import org.keycloak.connections.jpa.entityprovider.JpaEntityProvider;
import org.keycloak.connections.jpa.entityprovider.JpaEntityProviderFactory;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

public final class EmailQuotaEntityProviderFactory implements JpaEntityProviderFactory {

    @Override
    public String getId() {
        return "kansodo-email-quota";
    }

    @Override
    public void init(Config.Scope config) {}

    @Override
    public void postInit(KeycloakSessionFactory factory) {}

    @Override
    public void close() {}

    @Override
    public JpaEntityProvider create(KeycloakSession session) {
        return new JpaEntityProvider() {
            @Override
            public List<Class<?>> getEntities() {
                return List.of(VerificationEmailQuota.class);
            }

            @Override
            public String getChangelogLocation() {
                return "META-INF/email-quota-changelog.xml";
            }

            @Override
            public String getFactoryId() {
                return getId();
            }

            @Override
            public void close() {}
        };
    }
}
