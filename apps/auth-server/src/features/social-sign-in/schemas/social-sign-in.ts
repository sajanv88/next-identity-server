import * as v from "valibot";
import { SSO_PROVIDER_ID } from "@/shared/auth/social-providers";
import { message } from "@/shared/validation/fields";

export const SocialSignInSchema = v.object({
  provider: v.picklist(["google", "microsoft", "github", SSO_PROVIDER_ID], message("signInMethod")),
});
