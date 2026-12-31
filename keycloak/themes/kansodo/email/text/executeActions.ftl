<#ftl output_format="plainText">
${msg("executeActionsHeading")}

${msg("executeActionsIntro")}
<#if requiredActions??>
<#list requiredActions as action>
- ${msg("requiredAction." + action)}
</#list>
</#if>

${msg("executeActionsAction")}:
${link}

${msg("accountActionExpiry", linkExpirationFormatter(linkExpiration))}

${msg("executeActionsIgnore")}
