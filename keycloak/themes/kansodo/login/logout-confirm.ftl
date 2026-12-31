<#import "template.ftl" as layout>
<#import "buttons.ftl" as buttons>
<@layout.registrationLayout; section>
    <#if section = "header">
        ${msg("logoutConfirmTitle")}
    <#elseif section = "form">
        <div id="kc-logout-confirm">
            <p id="kansodo-logout-instructions" class="kansodo-description">${msg("logoutConfirmHeader")}</p>
            <form id="kc-logout-confirm-form" class="${properties.kcFormClass!}" action="${url.logoutConfirmAction}"
                  onsubmit="confirmLogout.disabled = true; return true;" method="post" aria-describedby="kansodo-logout-instructions">
                <input type="hidden" name="session_code" value="${logoutConfirm.code}">
                <@buttons.actionGroup>
                    <@buttons.button id="kc-logout" name="confirmLogout" label="doLogout"/>
                </@buttons.actionGroup>
            </form>
        </div>
    </#if>
</@layout.registrationLayout>
