import { dayOf, instantOf, Money, timeZoneNow, wallTimeOf } from "@sincpro/client-framework";
import {
  currencyNow,
  dayTextOf,
  instantTextOf,
  keyTextOf,
  numberHeldBy,
  numberTextOf,
  typedNumber,
  type ValueChoice,
  valueKindOf,
  type ValueSaid,
} from "@sincpro/client-framework/records";
import { Form } from "@sincpro/mobile-ui/Form";
import { Typography } from "@sincpro/mobile-ui/Typography";
import { type ReactNode, useState } from "react";
import { View } from "react-native";

import { numberTyped } from "./typed_number";

/** What a control of a field receives: its value, how to change it, and what is said of it now. */
export interface FieldControl {
  value: unknown;
  set: (value: unknown) => void;
  label: string;
  /** What was refused of it. */
  error?: string;
  required: boolean;
  readonly: boolean;
}

interface Controlled {
  control: FieldControl;
}
interface Chosen extends Controlled {
  choices: readonly ValueChoice[];
}

const NO_CHOICES: readonly ValueChoice[] = [];

/** What was refused, under a control that does not say it by itself. */
export function Refusable({ error, children }: { error?: string; children: ReactNode }) {
  return (
    <View className="gap-1">
      {children}
      {error === undefined ? null : (
        <Typography.Text
          accessibilityRole="alert"
          className="text-danger"
          variant="bodySmall"
        >
          {error}
        </Typography.Text>
      )}
    </View>
  );
}

function TextControl({ control, isLong = false }: Controlled & { isLong?: boolean }) {
  return (
    <Form.Input
      editable={!control.readonly}
      error={control.error}
      label={control.label}
      multiline={isLong}
      onChangeText={control.set}
      value={keyTextOf(control.value)}
    />
  );
}

interface NumberControlProps extends Controlled {
  locale?: string;
  isInteger: boolean;
  isMoney: boolean;
  /** The currency of a money written where there was none. */
  currency?: string;
  isExact?: boolean;
}

/**
 * A number, typed on the pad of digits. What was typed stays as it was typed — «12,» — until the field
 * is left: then it reads as what was understood. An exact one travels as text, and a money keeps its
 * currency, which its label says.
 */
function NumberControl({
  control,
  locale,
  isInteger,
  isMoney,
  currency,
  isExact,
}: NumberControlProps) {
  const { value, set, label, error, readonly } = control;
  const held = numberHeldBy(value);
  const money = Money.isMoney(value) ? value : null;
  const [typed, setTyped] = useState<{ text: string; number: number | null }>();
  // As it travels, with every digit of it — «105.50» —, and the decimals' mark of the region.
  const mark = (numberTextOf(1.5, locale) ?? "1.5").slice(1, 2);
  const written = keyTextOf(money === null ? value : money.amount).replace(".", mark);
  const unit = isMoney ? (money?.currency ?? currency ?? currencyNow()) : undefined;
  return (
    <Form.Input
      editable={!readonly}
      error={error}
      keyboardType={isInteger ? "number-pad" : "decimal-pad"}
      label={unit === undefined ? label : `${label} (${unit})`}
      onBlur={() => setTyped(undefined)}
      onChangeText={(next) => {
        const number = numberTyped(next);
        if (number === undefined) return;
        setTyped({ text: next, number });
        set(typedNumber(value, number, { isExact, currency }));
      }}
      value={typed !== undefined && typed.number === held ? typed.text : written}
    />
  );
}

const twoDigits = (number: number) => String(number).padStart(2, "0");

/** The day and the hour a date of the phone shows, with no zone: what a person picked. */
function wallOf(picked: Date): string {
  const day = [picked.getFullYear(), picked.getMonth() + 1, picked.getDate()].map(twoDigits);
  return `${day.join("-")}T${twoDigits(picked.getHours())}:${twoDigits(picked.getMinutes())}`;
}

/** A day has no zone: it is picked at its noon, which every zone has. */
function DayControl({ control, locale }: Controlled & { locale?: string }) {
  const { value, set, label, error, readonly } = control;
  const day = value instanceof Date ? dayOf(value.toISOString(), timeZoneNow()) : value;
  return (
    <Refusable error={error}>
      <Form.DatePicker
        format={(picked) => dayTextOf(wallOf(picked).slice(0, 10), locale) ?? ""}
        label={label}
        mode="date"
        onChange={(picked) => set(wallOf(picked).slice(0, 10))}
        readOnly={readonly}
        value={typeof day === "string" && day !== "" ? new Date(`${day}T12:00`) : null}
      />
    </Refusable>
  );
}

/** An instant, picked on the wall clock of the business's zone and not on the phone's. */
function InstantControl({ control, locale }: Controlled & { locale?: string }) {
  const { value, set, label, error, readonly } = control;
  const zone = timeZoneNow();
  const isDate = value instanceof Date;
  const instant = isDate ? value.toISOString() : value;
  const wall =
    typeof instant === "string" && instant !== "" ? wallTimeOf(instant, zone) : null;
  return (
    <Refusable error={error}>
      <Form.DatePicker
        format={(picked) =>
          instantTextOf(instantOf(wallOf(picked), zone) ?? picked.toISOString(), locale) ?? ""
        }
        label={label}
        mode="datetime"
        onChange={(picked) => {
          const next = instantOf(wallOf(picked), zone);
          set(isDate && next !== null ? new Date(next) : next);
        }}
        readOnly={readonly}
        value={wall === null ? null : new Date(wall)}
      />
    </Refusable>
  );
}

const optionsOf = (choices: readonly ValueChoice[]) =>
  choices.map((one) => ({ value: keyTextOf(one.value), label: one.label }));

const valuesOf = (choices: readonly ValueChoice[], chosen: readonly string[]) =>
  choices.filter((one) => chosen.includes(keyTextOf(one.value))).map((one) => one.value);

/** One of the values its structure names; one that may stay empty also offers none. */
function ChoiceControl({ control, choices }: Chosen) {
  const { value, set, label, error, readonly, required } = control;
  const none = required ? [] : [{ value: "", label: "—" }];
  return (
    <Form.Select<string>
      error={error}
      label={label}
      onChange={(chosen) => set(valuesOf(choices, [chosen])[0] ?? null)}
      options={[...none, ...optionsOf(choices)]}
      readOnly={readonly}
      value={keyTextOf(value) || null}
    />
  );
}

/** Several of them. */
function ChoicesControl({ control, choices }: Chosen) {
  const { value, set, label, error, readonly } = control;
  return (
    <Form.MultiSelect<string>
      disabled={readonly}
      error={error}
      label={label}
      onChange={(chosen) => set(valuesOf(choices, chosen))}
      options={optionsOf(choices)}
      value={Array.isArray(value) ? value.map(keyTextOf) : []}
    />
  );
}

function BooleanControl({ control }: Controlled) {
  const { value, set, label, error, readonly } = control;
  return (
    <Refusable error={error}>
      <Form.Switch
        disabled={readonly}
        label={label}
        onValueChange={set}
        value={value === true}
      />
    </Refusable>
  );
}

/** Words are written one beside the other, with a comma between them. */
function WordsControl({ control }: Controlled) {
  const { value, set } = control;
  const words = Array.isArray(value) ? value.map(keyTextOf) : [];
  const [typed, setTyped] = useState<{ text: string; words: string }>();
  const text = typed?.words === words.join("\n") ? typed.text : words.join(", ");
  const type = (next: unknown) => {
    const written = String(next)
      .split(",")
      .map((word) => word.trim())
      .filter((word) => word !== "");
    setTyped({ text: String(next), words: written.join("\n") });
    set(written);
  };
  return <TextControl control={{ ...control, value: text, set: type }} />;
}

/**
 * The control a value asks for on a phone, by what its structure says of it (`valueKindOf`, the same
 * answer a screen of the web is drawn by): a text, a number, a day, a yes or no, one of several.
 *
 *     <ValueControl control={control} {...valueModelOf(meta, "due_date", locale)} />
 */
export function ValueControl({
  control,
  locale,
  ...said
}: Controlled & ValueSaid & { locale?: string }) {
  const { type, choices = NO_CHOICES, currency, isExact } = said;
  const kind = valueKindOf(said);
  switch (kind) {
    case "choice":
      return <ChoiceControl choices={choices} control={control} />;
    case "choices":
      return <ChoicesControl choices={choices} control={control} />;
    case "boolean":
      return <BooleanControl control={control} />;
    case "number":
    case "money":
      return (
        <NumberControl
          control={control}
          currency={currency}
          isExact={isExact}
          isInteger={type === "integer"}
          isMoney={kind === "money"}
          locale={locale}
        />
      );
    case "date":
      return <DayControl control={control} locale={locale} />;
    case "datetime":
      return <InstantControl control={control} locale={locale} />;
    case "words":
      return <WordsControl control={control} />;
    case "textarea":
      return <TextControl control={control} isLong />;
    default:
      return <TextControl control={control} />;
  }
}
