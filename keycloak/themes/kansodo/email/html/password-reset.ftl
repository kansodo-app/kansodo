<#ftl output_format="HTML">
<#import "kansodo-layout.ftl" as layout>
<@layout.message heading=msg("passwordResetHeading")>
    <p style="margin: 0 0 24px;">${msg("passwordResetIntro")}</p>
    <@layout.button href=link label=msg("passwordResetAction") />
    <p style="margin: 0 0 16px;">${msg("passwordResetExpiry", linkExpirationFormatter(linkExpiration))}</p>
    <p style="margin: 0;">${msg("passwordResetIgnore")}</p>
</@layout.message>
