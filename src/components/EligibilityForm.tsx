import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { CloudApiError } from "../lib/cloudMapsApi";
import { countryOptions } from "../lib/countries";

/**
 * Neutral age and country questions. The form gives no hint about which
 * answers qualify; the server decides and returns only yes or no.
 */
export function EligibilityForm({
  onSubmit,
  onEligible,
  onIneligible,
}: {
  onSubmit: (age: number, country: string) => Promise<void>;
  onEligible: () => void | Promise<void>;
  onIneligible: () => void;
}) {
  const id = useId();
  const countries = useMemo(countryOptions, []);
  const ageField = useRef<HTMLInputElement>(null);
  const countryField = useRef<HTMLSelectElement>(null);
  const [age, setAge] = useState("");
  const [country, setCountry] = useState("");
  const [invalid, setInvalid] = useState<{ age?: string; country?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const years = /^\d{1,3}$/.test(age.trim()) ? Number(age.trim()) : 0;
    const problems = {
      age: years >= 1 && years <= 120 ? undefined : "Enter your age in whole years, using numbers only.",
      country: country ? undefined : "Select your country or territory of residence.",
    };
    setInvalid(problems);
    setError(null);
    if (problems.age) return ageField.current?.focus();
    if (problems.country) return countryField.current?.focus();
    setBusy(true);
    try {
      await onSubmit(years, country);
      await onEligible();
    } catch (err) {
      if (err instanceof CloudApiError && err.code === "ineligible") return onIneligible();
      setError(
        err instanceof TypeError
          ? "Can't reach the server. Check your connection."
          : err instanceof Error
            ? err.message
            : "Could not check your answers",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-4" noValidate onSubmit={(event) => void submit(event)}>
      <div className="space-y-1">
        <label className="block text-xs text-fog" htmlFor={`${id}-age`}>
          Your age in years
        </label>
        <input
          ref={ageField}
          id={`${id}-age`}
          className="hud-input min-h-[44px]"
          type="text"
          inputMode="numeric"
          maxLength={3}
          autoComplete="off"
          value={age}
          aria-required="true"
          aria-invalid={invalid.age ? true : undefined}
          aria-describedby={invalid.age ? `${id}-age-error` : undefined}
          onChange={(event) => setAge(event.target.value)}
        />
        {invalid.age && (
          <p id={`${id}-age-error`} className="text-[11px] text-danger">
            {invalid.age}
          </p>
        )}
      </div>
      <div className="space-y-1">
        <label className="block text-xs text-fog" htmlFor={`${id}-country`}>
          Country or territory of residence
        </label>
        <select
          ref={countryField}
          id={`${id}-country`}
          className="hud-input min-h-[44px]"
          value={country}
          aria-required="true"
          aria-invalid={invalid.country ? true : undefined}
          aria-describedby={
            invalid.country ? `${id}-country-error ${id}-country-hint` : `${id}-country-hint`
          }
          onChange={(event) => setCountry(event.target.value)}
        >
          <option value="">Select a country or territory</option>
          {countries.map((option) => (
            <option key={option.code} value={option.code}>
              {option.name}
            </option>
          ))}
        </select>
        <p id={`${id}-country-hint`} className="text-[11px] text-muted">
          Territories are listed separately. Choose the entry for where you live.
        </p>
        {invalid.country && (
          <p id={`${id}-country-error`} className="text-[11px] text-danger">
            {invalid.country}
          </p>
        )}
      </div>
      <p className="text-[11px] text-muted leading-relaxed">
        Your answers are checked and then discarded. If they meet the current requirements, the
        site records which requirements were met and when.
      </p>
      {error && (
        <p className="text-[11px] text-danger leading-relaxed" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="hud-btn hud-btn-active w-full" aria-disabled={busy}>
        {busy ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}
