<#ftl output_format="plainText">
${msg("passwordResetHeading")}

${msg("passwordResetIntro")}

${msg("passwordResetAction")}:
${link}

${msg("passwordResetExpiry", linkExpirationFormatter(linkExpiration))}

${msg("passwordResetIgnore")}
