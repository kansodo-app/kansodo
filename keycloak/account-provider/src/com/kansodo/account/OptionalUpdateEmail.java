package com.kansodo.account;

import org.keycloak.authentication.RequiredActionContext;
import org.keycloak.authentication.requiredactions.UpdateEmail;
import org.keycloak.models.UserModel;

/** A pending inbox confirmation must not prevent sign-in with the existing address. */
public final class OptionalUpdateEmail extends UpdateEmail {

    @Override
    public int order() {
        return 1;
    }

    @Override
    public void evaluateTriggers(RequiredActionContext context) {
        var user = context.getUser();
        if (
            "kansodo".equals(context.getRealm().getName()) &&
            user.getFirstAttribute(UserModel.EMAIL_PENDING) != null &&
            user
                .getRequiredActionsStream()
                .noneMatch(UserModel.RequiredAction.UPDATE_EMAIL.name()::equals)
        ) {
            return;
        }
        // Explicit administrator-required email updates keep their normal behavior.
        super.evaluateTriggers(context);
    }
}
