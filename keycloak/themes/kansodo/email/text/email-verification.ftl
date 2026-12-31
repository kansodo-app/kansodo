<#ftl output_format="plainText">
${msg("emailVerificationHeading")}

${msg("emailVerificationIntro")}

${msg("emailVerificationAction")}:
${link}

${msg("emailVerificationExpiry", linkExpirationFormatter(linkExpiration))}

${msg("emailVerificationIgnore")}
