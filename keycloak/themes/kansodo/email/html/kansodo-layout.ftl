<#ftl output_format="HTML">
<#import "template.ftl" as base>
<#macro message heading>
<@base.emailLayout>
    <div style="max-width: 520px; margin: 0 auto; padding: 24px; font-family: Arial, sans-serif; font-size: 16px; line-height: 1.6; color: #30382f;">
        <h1 style="margin: 0 0 20px; font-family: Georgia, serif; font-size: 30px; font-weight: normal; color: #3c4e32;">${heading}</h1>
        <#nested>
    </div>
</@base.emailLayout>
</#macro>
<#macro button href label>
    <p style="margin: 0 0 24px;"><a href="${href}" style="display: inline-block; padding: 12px 24px; border-radius: 7px; background-color: #4b6547; color: #ffffff; font-weight: bold; text-decoration: none;">${label}</a></p>
</#macro>
