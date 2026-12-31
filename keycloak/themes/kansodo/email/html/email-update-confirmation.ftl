<#ftl output_format="HTML">
<#import "kansodo-layout.ftl" as layout>
<@layout.message heading=msg("emailUpdateConfirmationHeading")>
    <p style="margin: 0 0 24px;">${msg("emailUpdateConfirmationIntro", newEmail)}</p>
    <@layout.button href=link label=msg("emailUpdateConfirmationAction") />
    <p style="margin: 0 0 16px;">${msg("accountActionExpiry", linkExpirationFormatter(linkExpiration))}</p>
    <p style="margin: 0;">${msg("emailUpdateConfirmationIgnore")}</p>
</@layout.message>
