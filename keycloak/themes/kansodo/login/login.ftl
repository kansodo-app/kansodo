<#-- Keycloak 26.8.1 login form; automatic field focus is disabled. -->
<#import "template.ftl" as layout>
<#import "field.ftl" as field>
<#import "buttons.ftl" as buttons>
<#import "social-providers.ftl" as identityProviders>
<#import "passkeys.ftl" as passkeys>
<#-- Keycloak selects the user from the existing SSO session during prompt=login. -->
<#assign verifying = usernameHidden?? && auth?has_content && auth.showUsername() && client.clientId == properties.webClientId>
<@layout.registrationLayout
    hideUsername=verifying
    backUrl=verifying?then(properties.appUrl + "/account", "")
    pageTitle=verifying?then(msg("kansodoVerificationTitle"), "")
    displayMessage=!messagesPerField.existsError('username','password') && !(verifying && message?has_content && message.summary == msg("reauthenticate"))
    displayInfo=!verifying && realm.password && realm.registrationAllowed && !registrationDisabled??; section>
<!-- template: login.ftl -->

    <#if section = "header">
        ${msg(verifying?then("kansodoConfirmIdentity", "loginAccountTitle"))}
    <#elseif section = "form">
        <#if verifying>
            <p class="kansodo-description">${msg("kansodoVerificationPrompt")}</p>
        </#if>
        <div id="kc-form">
          <div id="kc-form-wrapper">
            <#if realm.password>
                <form id="kc-form-login" class="${properties.kcFormClass!}" onsubmit="login.disabled = true; return true;" action="${url.loginAction}" method="post" novalidate="novalidate">
                    <#if !usernameHidden??>
                        <#assign label>
                            <#if !realm.loginWithEmailAllowed>${msg("username")}<#elseif !realm.registrationEmailAsUsername>${msg("usernameOrEmail")}<#else>${msg("email")}</#if>
                        </#assign>
                        <@field.input name="username" label=label error=messagesPerField.getFirstError('username','password')
                            autocomplete="${(enableWebAuthnConditionalUI?has_content)?then('username webauthn', 'username')}" value=login.username!'' />
                        <@field.password name="password" label=msg("password") error="" forgotPassword=realm.resetPasswordAllowed autocomplete="current-password">
                            <#if realm.rememberMe && !usernameHidden??>
                                <@field.checkbox name="rememberMe" label=msg("rememberMe") value=login.rememberMe?? />
                            </#if>
                        </@field.password>
                    <#else>
                        <@field.password name="password" label=msg("password") forgotPassword=(!verifying && realm.resetPasswordAllowed) autocomplete="current-password" />
                    </#if>

                    <input type="hidden" id="id-hidden-input" name="credentialId" <#if auth.selectedCredential?has_content>value="${auth.selectedCredential}"</#if>/>
                    <#if verifying>
                        <@buttons.actionGroup>
                            <@buttons.button id="kc-login" name="login" label="kansodoConfirmButton" />
                        </@buttons.actionGroup>
                    <#else>
                        <@buttons.loginButton />
                    </#if>
                </form>
            </#if>
            </div>
        </div>
        <@passkeys.conditionalUIData />
    <#elseif section = "socialProviders" >
        <#if realm.password && social.providers?? && social.providers?has_content>
            <@identityProviders.show social=social/>
        </#if>
    <#elseif section = "info" >
        <#if realm.password && realm.registrationAllowed && !registrationDisabled??>
            <div id="kc-registration-container">
                <div id="kc-registration">
                    <span>${msg("noAccount")} <a href="${url.registrationUrl}">${msg("doRegister")}</a></span>
                </div>
            </div>
        </#if>
    </#if>

</@layout.registrationLayout>
