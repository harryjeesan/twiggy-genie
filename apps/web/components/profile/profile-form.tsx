'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FieldError, FormAlert, Input, Label, inputClassName } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export interface ProfileFormValue {
  displayName: string;
  diet: string;
  allergens: string[];
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  budget: number | null;
}

export type CityAreas = Readonly<
  Record<string, readonly { name: string; lat: number; lng: number }[]>
>;

/** The picked area for saved coordinates, if they match one of the city's areas. */
function areaFor(areas: CityAreas, city: string, lat: number | null, lng: number | null): string {
  if (lat == null || lng == null) return '';
  return areas[city]?.find((a) => a.lat === lat && a.lng === lng)?.name ?? '';
}

/** Same rule as the server: letters, marks, digits, spaces and . ' - only. */
const NAME_PATTERN = /^[\p{L}\p{M}\p{N} .'-]*$/u;
export const NAME_MAX = 40;

const DIET_INFO: Record<string, { label: string; hint: string }> = {
  jain: { label: 'Jain', hint: 'Vegetarian, no egg, onion, garlic or root vegetables' },
  veg: { label: 'Vegetarian', hint: 'No meat, fish or egg' },
  eggetarian: { label: 'Eggetarian', hint: 'Vegetarian plus egg' },
  nonveg: { label: 'Non-vegetarian', hint: 'Everything' },
};

function allergenLabel(a: string): string {
  if (a === 'tree_nut') return 'Tree nuts';
  return a.charAt(0).toUpperCase() + a.slice(1);
}

export function ProfileForm({
  initial,
  diets,
  allergens: canonicalAllergens,
  cities,
  areas,
  welcome,
}: {
  initial: ProfileFormValue;
  diets: readonly string[];
  allergens: readonly string[];
  cities: readonly string[];
  areas: CityAreas;
  welcome: boolean;
}) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState(initial.displayName);
  const [diet, setDiet] = useState(initial.diet);
  const [selected, setSelected] = useState<string[]>(
    initial.allergens.filter((a) => canonicalAllergens.includes(a)),
  );
  const [other, setOther] = useState(
    initial.allergens.filter((a) => !canonicalAllergens.includes(a)).join(', '),
  );
  const [city, setCity] = useState(initial.city);
  const [address, setAddress] = useState(initial.address);
  const [area, setArea] = useState(() => areaFor(areas, initial.city, initial.lat, initial.lng));
  const [budget, setBudget] = useState(initial.budget != null ? String(initial.budget) : '500');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const cityOptions =
    initial.city && !cities.includes(initial.city) ? [initial.city, ...cities] : cities;

  function validate() {
    const errors: {
      name?: string;
      diet?: string;
      city?: string;
      budget?: string;
      address?: string;
    } = {};
    const name = displayName.trim();
    if (name.length > NAME_MAX) errors.name = `Keep your name to ${NAME_MAX} characters.`;
    else if (!NAME_PATTERN.test(name)) errors.name = "Use letters, numbers, spaces and . ' - only.";
    if (!diets.includes(diet)) errors.diet = 'Choose your diet.';
    if (!city) errors.city = 'Choose your city.';
    const n = Number(budget);
    if (!budget.trim()) errors.budget = 'Enter a budget in rupees.';
    else if (!Number.isInteger(n) || n <= 0)
      errors.budget = 'Budget must be a whole number of rupees above 0.';
    else if (n > 100000) errors.budget = 'Budget must be at most ₹1,00,000.';
    if (address.length > 500) errors.address = 'Keep the address under 500 characters.';
    return errors;
  }
  const errors = touched ? validate() : {};

  function toggle(a: string) {
    setSaved(false);
    setSelected((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    setSaved(false);
    if (Object.keys(validate()).length > 0) return;
    const extra = other
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const point = areas[city]?.find((a) => a.name === area);
    setBusy(true);
    try {
      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          display_name: displayName.trim(),
          diet,
          allergens: [...selected, ...extra],
          city,
          address: address.trim(),
          ...(point ? { lat: point.lat, lng: point.lng } : {}),
          budget: Number(budget),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        allergens: string[];
        display_name?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setError(body.error ?? 'Could not save your profile. Please try again.');
        return;
      }
      if (welcome) {
        window.location.assign('/');
        return;
      }
      // Show what the server stored (it normalises synonyms like "nuts").
      setSelected(body.allergens.filter((a) => canonicalAllergens.includes(a)));
      setOther(body.allergens.filter((a) => !canonicalAllergens.includes(a)).join(', '));
      setDisplayName(body.display_name ?? '');
      setSaved(true);
      // Re-render the page title with the saved name.
      router.refresh();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-5" onSubmit={onSubmit} noValidate>
      <FormAlert>{error}</FormAlert>
      {saved && (
        <FormAlert variant="success">
          Profile saved. Genie will use it from your next message.{' '}
          <Link href="/" className="underline">
            Chat with Genie
          </Link>
        </FormAlert>
      )}

      <div className="flex flex-col gap-1">
        <Label htmlFor="display-name">Your name (optional)</Label>
        <Input
          id="display-name"
          autoComplete="given-name"
          placeholder="e.g. Harry"
          maxLength={NAME_MAX}
          disabled={busy}
          value={displayName}
          aria-invalid={errors.name ? true : undefined}
          onChange={(e) => {
            setDisplayName(e.target.value);
            setSaved(false);
          }}
        />
        <FieldError>{errors.name}</FieldError>
      </div>

      <fieldset className="flex flex-col gap-2" disabled={busy}>
        <legend className="mb-1 text-xs font-medium text-muted-foreground">Diet</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {diets.map((d) => (
            <label
              key={d}
              className={cn(
                'flex cursor-pointer flex-col rounded-[var(--radius)] border border-border bg-muted px-3 py-2 text-sm',
                diet === d && 'border-primary bg-primary/10',
              )}
            >
              <span className="flex items-center gap-2">
                <input
                  type="radio"
                  name="diet"
                  value={d}
                  checked={diet === d}
                  onChange={() => {
                    setDiet(d);
                    setSaved(false);
                  }}
                  className="accent-[var(--color-primary)]"
                />
                <span className="font-medium">{DIET_INFO[d]?.label ?? d}</span>
              </span>
              <span className="pl-5 text-xs text-muted-foreground">{DIET_INFO[d]?.hint}</span>
            </label>
          ))}
        </div>
        <FieldError>{errors.diet}</FieldError>
      </fieldset>

      <fieldset className="flex flex-col gap-2" disabled={busy}>
        <legend className="mb-1 text-xs font-medium text-muted-foreground">Allergens</legend>
        <p className="text-xs text-muted-foreground">
          Genie never adds a dish that contains one of these.
        </p>
        <div className="flex flex-wrap gap-2">
          {canonicalAllergens.map((a) => {
            const on = selected.includes(a);
            return (
              <button
                key={a}
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(a)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors',
                  on
                    ? 'border-destructive/60 bg-destructive/15 text-destructive'
                    : 'border-border bg-muted text-muted-foreground hover:text-foreground',
                )}
              >
                {on ? '✕ ' : ''}
                {allergenLabel(a)}
              </button>
            );
          })}
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="other-allergens">Other allergens (comma separated)</Label>
          <Input
            id="other-allergens"
            placeholder="e.g. sesame, mustard"
            value={other}
            onChange={(e) => {
              setOther(e.target.value);
              setSaved(false);
            }}
          />
          <p className="text-xs text-muted-foreground">
            Common names like &quot;nuts&quot; or &quot;milk&quot; are mapped to the list above.
          </p>
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="city">City</Label>
          <select
            id="city"
            className={inputClassName}
            value={city}
            onChange={(e) => {
              setCity(e.target.value);
              setArea('');
              setSaved(false);
            }}
            aria-invalid={Boolean(errors.city)}
            disabled={busy}
          >
            <option value="">Choose a city…</option>
            {cityOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <FieldError>{errors.city}</FieldError>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="budget">Budget per order (₹)</Label>
          <Input
            id="budget"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={budget}
            onChange={(e) => {
              setBudget(e.target.value);
              setSaved(false);
            }}
            aria-invalid={Boolean(errors.budget)}
            disabled={busy}
          />
          <FieldError>{errors.budget}</FieldError>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="area">Delivery area</Label>
          <select
            id="area"
            className={inputClassName}
            value={area}
            onChange={(e) => {
              setArea(e.target.value);
              setSaved(false);
            }}
            disabled={busy || !areas[city]?.length}
          >
            <option value="">{city ? `${city} city centre` : 'Choose a city first'}</option>
            {(areas[city] ?? []).map((a) => (
              <option key={a.name} value={a.name}>
                {a.name}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            Delivery times are worked out from this area.
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="address">Address</Label>
          <textarea
            id="address"
            rows={2}
            maxLength={500}
            className={cn(inputClassName, 'h-auto resize-none py-2')}
            placeholder="Flat, building, street"
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              setSaved(false);
            }}
            aria-invalid={Boolean(errors.address)}
            disabled={busy}
          />
          <FieldError>{errors.address}</FieldError>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : welcome ? 'Save and start chatting' : 'Save profile'}
        </Button>
      </div>
    </form>
  );
}
