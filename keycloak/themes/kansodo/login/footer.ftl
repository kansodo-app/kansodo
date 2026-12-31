<#macro content backUrl="">
    <div class="kansodo-footer">
        <a class="kansodo-back-link" href="${backUrl?has_content?then(backUrl, properties.appUrl)}">Back to Kansodo</a>
    </div>
</#macro>
