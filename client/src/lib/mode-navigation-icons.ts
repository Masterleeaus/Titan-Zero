import { Bot, Inbox, Megaphone, type LucideIcon } from "lucide-react";
import type { ProductMode } from "./desk-product-mode.ts";

// Exhaustive by product mode: adding a destination without an icon must fail type checking.
export const MODE_ICONS: Readonly<Record<ProductMode, LucideIcon>> = {
  marketing: Megaphone,
  inbox: Inbox,
  chatbot: Bot,
};
