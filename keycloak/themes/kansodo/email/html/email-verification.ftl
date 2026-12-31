<#ftl output_format="HTML">
<#import "kansodo-layout.ftl" as layout>
<@layout.message heading=msg("emailVerificationHeading")>
    <p style="margin: 0 0 24px;">${msg("emailVerificationIntro")}</p>
    <@layout.button href=link label=msg("emailVerificationAction") />
    <p style="margin: 0 0 16px;">${msg("emailVerificationExpiry", linkExpirationFormatter(linkExpiration))}</p>
    <p style="margin: 0;">${msg("emailVerificationIgnore")}</p>
</@layout.message>
