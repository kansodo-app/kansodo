<#-- Keycloak 26.8.1 password update form without autofocus or visibility controls. -->
<#import "template.ftl" as layout>
<#import "password-commons.ftl" as passwordCommons>
<#import "field.ftl" as field>
<#import "buttons.ftl" as buttons>
<#import "password-validation.ftl" as validator>

<#macro maskedPassword name label fieldName=name>
    <#local error=messagesPerField.get(fieldName)>
    <@field.group name=name label=label error=error>
        <span class="${properties.kcInputClass!} <#if error?has_content>${properties.kcError!}</#if>">
            <input id="${name}" name="${name}" type="password" autocomplete="new-password"
                   aria-invalid="${error?has_content?c}" aria-describedby="input-error-container-${name}"/>
            <@field.errorIcon error=error/>
        </span>
    </@field.group>
</#macro>

<@layout.registrationLayout displayMessage=!messagesPerField.existsError('password','password-confirm'); section>
    <#if section = "header">
        ${msg("updatePasswordTitle")}
    <#elseif section = "form">
        <form id="kc-passwd-update-form" class="${properties.kcFormClass!}" onsubmit="login.disabled = true; return true;" action="${url.loginAction}" method="post" novalidate="novalidate">
            <@maskedPassword name="password-new" label=msg("passwordNew") fieldName="password"/>
            <@maskedPassword name="password-confirm" label=msg("passwordConfirm")/>

            <div class="${properties.kcFormGroupClass!}">
                <@passwordCommons.logoutOtherSessions/>
            </div>

            <@buttons.actionGroup horizontal=true>
                <@buttons.button id="kc-submit" name="login" label="doSubmit"/>
                <#if isAppInitiatedAction??>
                    <@buttons.button id="kc-cancel" label="doCancel" name="cancel-aia" type="secondary"/>
                </#if>
            </@buttons.actionGroup>
        </form>

        <@validator.templates/>
        <@validator.script field="password-new"/>
    </#if>
</@layout.registrationLayout>
