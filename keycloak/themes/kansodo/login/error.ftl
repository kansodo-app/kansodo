<#import "template.ftl" as layout>
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        ${kcSanitize(msg("errorTitle"))?no_esc}
    <#elseif section = "form">
        <div id="kc-error-message" class="kansodo-error-message" role="alert">
            <p class="kansodo-description">${kcSanitize(message.summary)?no_esc}</p>
            <#if traceId??>
                <p class="kansodo-error-reference" id="traceId">${msg("traceIdSupportMessage", traceId)}</p>
            </#if>
        </div>
    </#if>
</@layout.registrationLayout>
