<#ftl output_format="plainText">
${msg("emailUpdateConfirmationHeading")}

${msg("emailUpdateConfirmationIntro", newEmail)}

${msg("emailUpdateConfirmationAction")}:
${link}

${msg("accountActionExpiry", linkExpirationFormatter(linkExpiration))}

${msg("emailUpdateConfirmationIgnore")}
