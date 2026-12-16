import {
  IconFile,
  IconForms,
  IconKeyboard,
  IconPassword,
  IconPlug,
  IconPointer,
  IconShieldX,
  IconTerminal2,
  IconWorldOff,
} from "@tabler/icons-react";
import type * as React from "react";
import { RULE_TEMPLATES } from "@/lib/boundaries/rules";

type Icon = React.ComponentType<{ className?: string }>;

/** The ready-made rules' marks, in the order `RULE_TEMPLATES` lists them. */
const TEMPLATE_ICONS: Icon[] = [IconForms, IconPassword, IconWorldOff];

/**
 * The mark for a rule, from what it is about, so a list of rules is not one shield five times.
 *
 * A ready-made rule has its own. Any other is read for what it names: an app's tool, a file, a
 * command, a page, a key, a click. A rule that names none of them keeps the shield.
 */
export function ruleIcon(rule: string): Icon {
  const template = RULE_TEMPLATES.findIndex(
    (one) => one.rule === rule || one.formerRules?.includes(rule),
  );
  if (template !== -1) return TEMPLATE_ICONS[template] ?? IconShieldX;
  if (rule.includes("mcp.")) return IconPlug;
  if (/\bfile\b/.test(rule)) return IconFile;
  if (/\bcommand\b/.test(rule)) return IconTerminal2;
  if (rule.includes("page.") || rule.includes('"navigate"'))
    return IconWorldOff;
  if (/\bkey\b/.test(rule) || rule.includes('"type"')) return IconKeyboard;
  if (rule.includes("element.") || rule.includes('"activate"'))
    return IconPointer;
  return IconShieldX;
}
