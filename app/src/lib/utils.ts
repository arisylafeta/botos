import { twMerge } from "tailwind-merge";

// biome-ignore lint/suspicious/noExplicitAny: matches clsx ClassDictionary so Base UI state-callback className unions remain assignable
export type ClassDictionary = Record<string, any>;
export type ClassArray = ClassValue[];
export type ClassValue =
  | ClassArray
  | ClassDictionary
  | string
  | number
  | bigint
  | null
  | boolean
  | undefined;

function toClassString(value: ClassValue): string {
  if (!value) return "";
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (typeof value === "bigint") {
    return String(value);
  }
  if (Array.isArray(value)) {
    let out = "";
    for (const item of value) {
      const part = toClassString(item);
      if (part) {
        if (out) out += " ";
        out += part;
      }
    }
    return out;
  }
  if (typeof value === "object") {
    let out = "";
    for (const [key, active] of Object.entries(value)) {
      if (active) {
        if (out) out += " ";
        out += key;
      }
    }
    return out;
  }
  return "";
}

export function clsx(...inputs: ClassValue[]): string {
  let out = "";
  for (const input of inputs) {
    const part = toClassString(input);
    if (part) {
      if (out) out += " ";
      out += part;
    }
  }
  return out;
}

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(...inputs));
}
