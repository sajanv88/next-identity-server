import * as v from "valibot";
import { EmailSchema } from "@/shared/validation/fields";

export const SsoSignInSchema = v.object({ email: EmailSchema });
