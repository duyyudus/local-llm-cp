import { useState } from "react";

import { Select } from "../../components/Select";
import { CTX_SIZES } from "./form";

const CUSTOM = "custom";

const OPTIONS = [
  { value: "", label: "model default" },
  ...CTX_SIZES.map((size) => ({ value: size, label: `${size} (${Number(size) / 1024}K)` })),
  { value: CUSTOM, label: "custom" },
];

/** A context size from the list, or any other through "custom". */
export function ContextSizeField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  // Kept apart from the value, so typing a listed size does not close the custom field.
  const [chosen, setChosen] = useState(false);
  const custom = chosen || (value !== "" && !CTX_SIZES.includes(value));

  return (
    <div className="flex flex-col gap-2">
      <Select
        label="Context size"
        mono
        onChange={(next) => {
          setChosen(next === CUSTOM);
          if (next !== CUSTOM) onChange(next);
        }}
        options={OPTIONS}
        value={custom ? CUSTOM : value}
      />
      {custom ? (
        <input
          aria-label="Custom context size"
          className="input input-bordered input-sm font-mono text-xs"
          inputMode="numeric"
          onChange={(event) => {
            setChosen(true);
            onChange(event.target.value);
          }}
          placeholder="number of tokens"
          value={value}
        />
      ) : null}
    </div>
  );
}
