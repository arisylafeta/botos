import { type ClassValue, clsx } from "./utils";

type StringToBoolean<T> = T extends "true" | "false" ? boolean : T;
type ConfigSchema = Record<string, Record<string, ClassValue>>;
type ClassProp = { class?: ClassValue; className?: ClassValue };

type ConfigVariants<T extends ConfigSchema> = {
  [Variant in keyof T]?: StringToBoolean<keyof T[Variant]> | null | undefined;
};

type ConfigVariantsMulti<T extends ConfigSchema> = {
  [Variant in keyof T]?:
    | StringToBoolean<keyof T[Variant]>
    | StringToBoolean<keyof T[Variant]>[]
    | undefined;
};

type Config<T extends ConfigSchema> = {
  variants?: T;
  defaultVariants?: ConfigVariants<T>;
  compoundVariants?: (ConfigVariantsMulti<T> & ClassProp)[];
};

type Props<T> = T extends ConfigSchema
  ? ConfigVariants<T> & ClassProp
  : ClassProp;

// biome-ignore lint/suspicious/noExplicitAny: matches class-variance-authority's generic helper signature
export type VariantProps<Component extends (...args: any) => any> = Omit<
  NonNullable<Parameters<Component>[0]>,
  "class" | "className"
>;

function falsyToString<T>(value: T): T | string {
  if (typeof value === "boolean") return `${value}`;
  return value === 0 ? "0" : value;
}

/**
 * Lightweight typed replacement for `class-variance-authority`.
 * Supports `variants`, `defaultVariants`, `compoundVariants`, and `class`/`className` overrides.
 */
export function cva<T extends ConfigSchema = ConfigSchema>(
  base?: ClassValue,
  config?: Config<T>,
): (props?: Props<T>) => string {
  return (props?: Props<T>) => {
    if (!config?.variants) {
      return clsx(base, props?.class, props?.className);
    }

    const { variants, defaultVariants, compoundVariants } = config;
    const resolved: Record<string, unknown> = {};
    const variantClasses: ClassValue[] = [];

    for (const variant of Object.keys(variants)) {
      const propValue = (props as Record<string, unknown> | undefined)?.[
        variant
      ];
      const defaultValue = (
        defaultVariants as Record<string, unknown> | undefined
      )?.[variant];
      if (propValue === null) {
        resolved[variant] = null;
        continue;
      }
      const chosen = propValue !== undefined ? propValue : defaultValue;
      resolved[variant] = chosen;
      const key = falsyToString(chosen);
      if (typeof key === "string") {
        variantClasses.push(variants[variant]?.[key]);
      }
    }

    const compoundClasses: ClassValue[] = [];
    if (compoundVariants) {
      for (const compound of compoundVariants) {
        const {
          class: cvClass,
          className: cvClassName,
          ...conditions
        } = compound;
        let matches = true;
        for (const [key, expected] of Object.entries(conditions)) {
          const actual = resolved[key];
          if (Array.isArray(expected)) {
            if (!expected.includes(actual as never)) {
              matches = false;
              break;
            }
          } else if (actual !== expected) {
            matches = false;
            break;
          }
        }
        if (matches) {
          compoundClasses.push(cvClass, cvClassName);
        }
      }
    }

    return clsx(
      base,
      variantClasses,
      compoundClasses,
      props?.class,
      props?.className,
    );
  };
}
