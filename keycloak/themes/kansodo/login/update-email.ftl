<#import "template.ftl" as layout>
<#import "password-commons.ftl" as passwordCommons>
<#import "user-profile-commons.ftl" as userProfileCommons>
<#import "field.ftl" as field>
<#import "buttons.ftl" as buttons>
<@layout.registrationLayout displayMessage=!messagesPerField.existsError('email') displayRequiredFields=false displayDescription=true; section>
    <#if section = "header">
        ${msg("updateEmailTitle")}
    <#elseif section = "description">
        <p id="kansodo-update-email-instructions" class="kansodo-description">${msg("kansodoUpdateEmailInstruction")}</p>
    <#elseif section = "form">
        <form id="kc-update-email-form" class="${properties.kcFormClass!}" action="${url.loginAction}"
              method="post" aria-describedby="kansodo-update-email-instructions">
            <#-- Keycloak validates the same address as both email and username. -->
            <#assign emailError=messagesPerField.get("email")>
            <#if emailError?contains(msg("missingEmailMessage"))>
                <#assign emailError=msg("missingEmailMessage")>
            <#elseif emailError?contains(msg("emailExistsMessage"))>
                <#assign emailError=msg("emailExistsMessage")>
            </#if>
            <#if emailError?has_content && profile.attributes?size == 1 && profile.attributes[0].name == "email">
                <@field.group name="email" label=msg("email") required=true error=emailError>
                    <div class="${properties.kcInputWrapperClass!}">
                        <@userProfileCommons.inputFieldByType attribute=profile.attributes[0]/>
                    </div>
                </@field.group>
            <#else>
                <@userProfileCommons.userProfileFormFields/>
            </#if>
            <div class="${properties.kcFormGroupClass!}">
                <@passwordCommons.logoutOtherSessions/>
            </div>
            <@buttons.actionGroup>
                <@buttons.button id="kc-submit" label="kansodoSendConfirmation"/>
                <#if isAppInitiatedAction??>
                    <@buttons.button id="kc-cancel" label="doCancel" type="secondary" name="cancel-aia" value="true"/>
                </#if>
            </@buttons.actionGroup>
        </form>
    </#if>
</@layout.registrationLayout>
