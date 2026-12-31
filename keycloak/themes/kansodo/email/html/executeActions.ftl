<#ftl output_format="HTML">
<#import "kansodo-layout.ftl" as layout>
<@layout.message heading=msg("executeActionsHeading")>
    <p style="margin: 0 0 16px;">${msg("executeActionsIntro")}</p>
    <#if requiredActions??>
        <ul style="margin: 0 0 24px; padding-left: 24px;">
            <#list requiredActions as action><li>${msg("requiredAction." + action)}</li></#list>
        </ul>
    </#if>
    <@layout.button href=link label=msg("executeActionsAction") />
    <p style="margin: 0 0 16px;">${msg("accountActionExpiry", linkExpirationFormatter(linkExpiration))}</p>
    <p style="margin: 0;">${msg("executeActionsIgnore")}</p>
</@layout.message>
