<#ftl output_format="HTML">
<#import "kansodo-layout.ftl" as layout>
<@layout.message heading=msg("identityProviderLinkHeading", identityProviderDisplayName)>
    <p style="margin: 0 0 16px;">${msg("identityProviderLinkIntro", identityProviderDisplayName, identityProviderContext.username)}</p>
    <p style="margin: 0 0 24px;">${msg("identityProviderLinkExplanation", identityProviderDisplayName)}</p>
    <@layout.button href=link label=msg("identityProviderLinkAction", identityProviderDisplayName) />
    <p style="margin: 0 0 16px;">${msg("accountActionExpiry", linkExpirationFormatter(linkExpiration))}</p>
    <p style="margin: 0;">${msg("identityProviderLinkIgnore")}</p>
</@layout.message>
