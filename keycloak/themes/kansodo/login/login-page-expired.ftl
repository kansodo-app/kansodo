<#import "template.ftl" as layout>
<#import "buttons.ftl" as buttons>
<@layout.registrationLayout; section>
    <#if section = "header">
        ${msg("pageExpiredTitle")}
    <#elseif section = "form">
        <p class="kansodo-description">${msg("kansodoPageExpiredMessage")}</p>
        <@buttons.actionGroup>
            <@buttons.buttonLink id="loginRestartLink" href=url.loginRestartFlowUrl
                label="kansodoRestartSignIn" class=["kcButtonPrimaryClass", "kcButtonBlockClass"]/>
            <@buttons.buttonLink id="loginContinueLink" href=url.loginAction label="kansodoContinueSignIn"/>
        </@buttons.actionGroup>
    </#if>
</@layout.registrationLayout>
