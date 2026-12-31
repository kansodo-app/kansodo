<#ftl output_format="plainText">
${msg("identityProviderLinkHeading", identityProviderDisplayName)}

${msg("identityProviderLinkIntro", identityProviderDisplayName, identityProviderContext.username)}

${msg("identityProviderLinkExplanation", identityProviderDisplayName)}

${msg("identityProviderLinkAction", identityProviderDisplayName)}:
${link}

${msg("accountActionExpiry", linkExpirationFormatter(linkExpiration))}

${msg("identityProviderLinkIgnore")}
