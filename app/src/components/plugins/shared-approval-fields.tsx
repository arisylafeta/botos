import {
  describeApproval,
  type SharedUseApproval,
} from "@/lib/plugins/shared-use";

export function sharedSectionSentence(
  effect: "read" | "write",
  shared: boolean,
): string | null {
  if (!shared) return null;
  return effect === "write"
    ? "Anyone who can use this Bot can do this as the shared account."
    : "Anyone who can use this Bot can read what this account can read.";
}

/**
 * Who may use a shared account through one Bot: the audience the Bot has now, offered as the
 * default, and only ever NARROWED here. Named people are offered only when the Bot is published to
 * named people, because that list is what a `people` approval records.
 */
/** One choice: a row tall enough for a thumb, with the fill a row takes under the pointer. */
const CHOICE =
  "-mx-2 flex min-h-9 cursor-pointer items-center gap-2.5 rounded-row px-2 py-1.5 transition-colors duration-fast ease-out hover:bg-surface-hover max-sm:min-h-11";

export function SharedApprovalFields({
  value,
  onChange,
}: {
  value: SharedUseApproval;
  onChange: (next: SharedUseApproval) => void;
}) {
  const named = value.audience === "people" || value.members.length > 0;
  const options: { audience: SharedUseApproval["audience"]; label: string }[] =
    [
      { audience: "owner", label: "Only its owner" },
      ...(named
        ? [
            {
              audience: "people" as const,
              label: `Named: ${describeApproval({ ...value, audience: "people", outsideInput: false })}`,
            },
          ]
        : []),
      { audience: "team", label: "Everyone" },
    ];
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0 text-sm">
      <legend className="mb-1.5 p-0 font-medium">
        Who can use the shared account through this Bot
      </legend>
      {options.map((option) => (
        <label className={CHOICE} key={option.audience}>
          <input
            className="size-4 shrink-0 accent-primary"
            checked={value.audience === option.audience}
            name="shared-audience"
            onChange={() =>
              onChange({
                ...value,
                audience: option.audience,
                members: option.audience === "people" ? value.members : [],
              })
            }
            type="radio"
          />
          {option.label}
        </label>
      ))}
      <label className={CHOICE}>
        <input
          className="size-4 shrink-0 accent-primary"
          checked={value.outsideInput}
          onChange={(event) =>
            onChange({ ...value, outsideInput: event.target.checked })
          }
          type="checkbox"
        />
        Messages from outside (email, Slack, webhooks) can use it
      </label>
    </fieldset>
  );
}
