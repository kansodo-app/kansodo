<#ftl output_format="plainText">
<#assign passwordChanged = (event.getDetail("credential_type")!"") == "password">
${msg(passwordChanged?then("passwordChangedHeading", "credentialChangedHeading"))}

${msg(passwordChanged?then("passwordChangedIntro", "credentialChangedIntro"), event.date?string("yyyy-MM-dd HH:mm:ss z"), event.ipAddress!"unknown")}

${msg("passwordChangedIgnore")}

${msg(passwordChanged?then("passwordChangedHelp", "credentialChangedHelp"))}
