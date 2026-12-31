<#import "template.ftl" as layout>
<#import "buttons.ftl" as buttons>
<#-- A header can be a message key or already translated by the action handler. -->
<#if messageHeader?? && messageHeader?has_content>
    <#assign heading = msg(messageHeader)>
<#else>
    <#assign heading = msg("kansodoInfoTitle")>
</#if>
<#assign confirmEmail = messageHeader?? && ["confirmEmailAddressVerificationHeader", msg("confirmEmailAddressVerificationHeader")]?seq_contains(messageHeader)>
<@layout.registrationLayout displayMessage=false pageTitle=msg("kansodoInfoPageTitle", heading) backUrl=(pageRedirectUri!""); section>
    <#if section = "header">
        ${kcSanitize(heading)?no_esc}
    <#elseif section = "form">
        <div id="kc-info-message" class="kansodo-info-message">
            <p class="kansodo-description">
                ${kcSanitize(message.summary)?no_esc}<#if requiredActions??><#list requiredActions>: <b><#items as reqActionItem>${kcSanitize(msg("requiredAction.${reqActionItem}"))?no_esc}<#sep>, </#items></b></#list></#if>
            </p>
            <#if actionUri?has_content && !(skipLink??)>
                <div class="kansodo-info-actions">
                    <@buttons.actionGroup>
                        <@buttons.buttonLink id="kc-info-action" href=actionUri
                            label=confirmEmail?then("kansodoConfirmEmail", "kansodoContinue")
                            class=["kcButtonPrimaryClass", "kcButtonBlockClass"]/>
                    </@buttons.actionGroup>
                </div>
            </#if>
        </div>
    </#if>
</@layout.registrationLayout>
