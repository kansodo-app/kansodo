# Keep the official Keycloak distribution; use a JVM that also supports older CPUs.
FROM quay.io/keycloak/keycloak:26.8.4-2@sha256:d6fa62cdbf02f731d58ecc23d26dc90d3696a7bd839d6452189ad19b454bb165 AS distribution

FROM eclipse-temurin:25.0.5.1_2-jdk-jammy@sha256:511b1bc3d37a73f53a66a5bb38f15ec4564214eb4db3ecc3dad364352e7429e5 AS provider-build
COPY --from=distribution /opt/keycloak/lib/lib/main /keycloak-libs

RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /provider

COPY keycloak/account-provider/src ./src
COPY keycloak/account-provider/resources ./resources
COPY keycloak/account-provider/tests ./tests
RUN mkdir -p classes \
    && javac --release 21 -cp '/keycloak-libs/*' -d classes \
       src/com/kansodo/account/*.java \
    && mkdir -p test-classes \
    && javac --release 21 -cp classes -d test-classes tests/VerificationEmailWindowTest.java \
    && java -cp classes:test-classes com.kansodo.account.VerificationEmailWindowTest \
    && cp -R resources/. classes/ \
    && jar --create --file kansodo-account.jar -C classes .

FROM eclipse-temurin:25.0.5.1_2-jre-jammy@sha256:61902da0fe68cdaaf5f17c467b2caefad3fe5c82c8de7bc5a994b6d3cb32c9d0

RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*

COPY --from=distribution --chown=1000:0 /opt/keycloak /opt/keycloak

WORKDIR /opt/keycloak

COPY --from=provider-build --chown=1000:0 /provider/kansodo-account.jar ./providers/kansodo-account.jar
COPY --chown=1000:0 keycloak/themes/kansodo ./themes/kansodo
COPY --chown=1000:0 keycloak/themes/kansodo/common/resources ./themes/kansodo/login/resources
COPY --chown=1000:0 keycloak/themes/kansodo/common/resources ./themes/kansodo/account/resources

USER 1000

ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_CACHE=local

RUN bin/kc.sh build

EXPOSE 8080 9000

ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
