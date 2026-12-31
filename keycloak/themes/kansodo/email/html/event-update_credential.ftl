<#ftl output_format="HTML">
<#import "kansodo-layout.ftl" as layout>
<#assign passwordChanged = (event.getDetail("credential_type")!"") == "password">
<#assign headingKey = passwordChanged?then("passwordChangedHeading", "credentialChangedHeading")>
<#assign introKey = passwordChanged?then("passwordChangedIntro", "credentialChangedIntro")>
<@layout.message heading=msg(headingKey)>
    <p style="margin: 0 0 24px;">${msg(introKey, event.date?string("yyyy-MM-dd HH:mm:ss z"), event.ipAddress!"unknown")}</p>
    <p style="margin: 0 0 16px;">${msg("passwordChangedIgnore")}</p>
    <p style="margin: 0;">${msg(passwordChanged?then("passwordChangedHelp", "credentialChangedHelp"))}</p>
</@layout.message>
