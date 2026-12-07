import type { PromptField } from "@/lib/routines/checkinConfig";

const SCALE_1_TO_10 = Array.from({ length: 10 }, (_, i) => i + 1);

/**
 * The prompt-and-answer body every day's journal shares: Momentum Monday,
 * Talking Tuesday, Thursday Thoughts, Feel Good Friday and Set Up Sunday all
 * render their config-driven prompts through this one component, so the whole
 * week reads as a single journal. Fields are uncontrolled (`defaultValue` /
 * `defaultChecked` from the already-saved answers -- finding E2), so this needs
 * no client state and works inside any server-action form.
 */
export function CheckinPrompts({
  fields,
  answers,
}: {
  fields: PromptField[];
  /** The already-saved answers, keyed by field key (missing key = blank). */
  answers: Record<string, string>;
}) {
  return (
    <>
      {fields.map((field) =>
        field.type === "scale" ? (
          <fieldset key={field.key} className="text-sm">
            <legend className="mb-2 font-medium">{field.label}</legend>
            <div className="grid grid-cols-5 gap-2 sm:flex sm:flex-wrap">
              {SCALE_1_TO_10.map((n) => (
                <label key={n}>
                  <input
                    type="radio"
                    name={field.key}
                    value={n}
                    defaultChecked={answers[field.key] === String(n)}
                    className="peer sr-only"
                  />
                  <span className="flex h-11 w-full cursor-pointer items-center justify-center border border-rule-border text-sm sm:w-11 lg:h-9 lg:w-9 peer-checked:bg-brand-accent peer-checked:text-brand-accent-foreground">
                    {n}
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">Private to you. Never shared or reported.</p>
          </fieldset>
        ) : (
          <label key={field.key} className="block text-sm">
            <span className="font-medium">{field.label}</span>
            {field.type === "textarea" ? (
              <textarea
                name={field.key}
                rows={field.rows ?? 2}
                placeholder={field.placeholder}
                defaultValue={answers[field.key] ?? ""}
                className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2"
              />
            ) : (
              <input
                name={field.key}
                type="text"
                placeholder={field.placeholder}
                defaultValue={answers[field.key] ?? ""}
                className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2"
              />
            )}
          </label>
        )
      )}
    </>
  );
}
