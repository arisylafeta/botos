import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  componentExclusions,
  componentFunctions,
  components,
} from "../db/schema";
import { dataFunction } from "./functions";
import {
  BUILD,
  ComponentNotFoundError,
  type ComponentStore,
  SandboxedPublicationRequiredError,
} from "./store-types";

export type {
  CatalogueEntry,
  ComponentDecision,
  ComponentRecord,
  ComponentStore,
  GrantedComponent,
} from "./store-types";
export {
  BUILD,
  ComponentNotFoundError,
  SandboxedPublicationRequiredError,
} from "./store-types";

const isoString = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : value;

const iso = (value: Date | string | null): string | null =>
  value === null ? null : isoString(value);

export function createComponentStore(database: Database): ComponentStore {
  async function requireComponent(name: string) {
    const [row] = await database
      .select()
      .from(components)
      .where(eq(components.name, name))
      .limit(1);
    if (!row) throw new ComponentNotFoundError(name);
    return row;
  }

  return {
    async syncCatalogue(entries) {
      if (entries.length === 0) return { added: [] };

      const existing = await database
        .select({ name: components.name })
        .from(components);
      const known = new Set(existing.map((row) => row.name));
      const missing = entries.filter((entry) => !known.has(entry.name));
      if (missing.length === 0) return { added: [] };

      const inserted = await database
        .insert(components)
        .values(
          missing.map((entry) => ({
            name: entry.name,
            title: entry.title,
            kind: entry.kind,
            draftDescription: entry.description,
            // Published on arrival, so a fresh install can draw from the moment it starts.
            publishedDescription: entry.description,
            published: true,
            publishedAt: new Date(),
            updatedBy: BUILD,
          })),
        )
        // Concurrent page loads announcing the same new component are no-ops; `returning` reports
        // only the rows this call won so audit trails never record duplicates.
        .onConflictDoNothing()
        .returning({ name: components.name });

      return { added: inserted.map((row) => row.name) };
    },

    async followBuild(defaults) {
      if (defaults.length === 0) return [];
      const rows = await database
        .select({
          name: components.name,
          title: components.title,
          draftDescription: components.draftDescription,
          publishedDescription: components.publishedDescription,
          updatedBy: components.updatedBy,
        })
        .from(components)
        .where(
          and(
            inArray(
              components.name,
              defaults.map((entry) => entry.name),
            ),
            eq(components.updatedBy, BUILD),
          ),
        );
      const current = new Map(rows.map((row) => [row.name, row]));
      // Read only to skip the statements that would change nothing. The decision is the UPDATE's own
      // WHERE below, so a row an administrator edits after this read is still left alone.
      const stale = defaults.filter((entry) => {
        const row = current.get(entry.name);
        return (
          row !== undefined &&
          (row.title !== entry.title ||
            row.draftDescription !== entry.description ||
            row.publishedDescription !== entry.description)
        );
      });

      const refreshed: string[] = [];
      for (const entry of stale) {
        // One conditional statement per component. Two replicas starting at once both run it, and
        // only the first changes the row: the second finds nothing different and returns nothing, so
        // the trail names the change once.
        const changed = await database
          .update(components)
          .set({
            title: entry.title,
            draftDescription: entry.description,
            publishedDescription: entry.description,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(components.name, entry.name),
              eq(components.updatedBy, BUILD),
              or(
                ne(components.title, entry.title),
                ne(components.draftDescription, entry.description),
                ne(components.publishedDescription, entry.description),
                isNull(components.publishedDescription),
              ),
            ),
          )
          .returning({ name: components.name });
        refreshed.push(...changed.map((row) => row.name));
      }
      return refreshed;
    },

    async list() {
      const rows = await database
        .select()
        .from(components)
        .orderBy(asc(components.kind), asc(components.title));
      if (rows.length === 0) return [];

      const functionRows = await database
        .select()
        .from(componentFunctions)
        .where(
          inArray(
            componentFunctions.componentName,
            rows.map((row) => row.name),
          ),
        );
      const functionsByComponent = new Map<string, string[]>();
      for (const row of functionRows) {
        const list = functionsByComponent.get(row.componentName) ?? [];
        list.push(row.functionName);
        functionsByComponent.set(row.componentName, list);
      }

      const exclusionRows = await database
        .select()
        .from(componentExclusions)
        .where(
          inArray(
            componentExclusions.componentName,
            rows.map((row) => row.name),
          ),
        );

      const byComponent = new Map<string, string[]>();
      for (const exclusion of exclusionRows) {
        const list = byComponent.get(exclusion.componentName) ?? [];
        list.push(exclusion.agentId);
        byComponent.set(exclusion.componentName, list);
      }

      return rows.map((row) => ({
        name: row.name,
        title: row.title,
        kind: row.kind,
        draftDescription: row.draftDescription,
        publishedDescription: row.publishedDescription,
        published: row.published,
        publishedAt: iso(row.publishedAt),
        updatedBy: row.updatedBy,
        updatedAt: isoString(row.updatedAt),
        hasUnpublishedChanges:
          row.draftDescription !== (row.publishedDescription ?? ""),
        withheldFrom: (byComponent.get(row.name) ?? []).sort(),
        functions: (functionsByComponent.get(row.name) ?? []).sort(),
      }));
    },

    async listForAgent(agentId) {
      const rows = await database
        .select({
          name: components.name,
          description: components.publishedDescription,
        })
        .from(components)
        // Joined on this Bot specifically, so another Bot's withholding cannot remove a row here.
        .leftJoin(
          componentExclusions,
          and(
            eq(componentExclusions.componentName, components.name),
            eq(componentExclusions.agentId, agentId),
          ),
        )
        .where(
          and(
            eq(components.published, true),
            isNull(componentExclusions.agentId),
          ),
        )
        .orderBy(asc(components.name));

      // A published row with no description is not a thing the model can be told about, so it is left
      // out rather than sent as an empty string it would have to guess the meaning of.
      return rows.flatMap((row) =>
        row.description
          ? [{ name: row.name, description: row.description }]
          : [],
      );
    },

    async decide(name, agentId) {
      const [row] = await database
        .select({
          published: components.published,
          description: components.publishedDescription,
          title: components.title,
          withheldFrom: componentExclusions.agentId,
        })
        .from(components)
        .leftJoin(
          componentExclusions,
          and(
            eq(componentExclusions.componentName, components.name),
            eq(componentExclusions.agentId, agentId),
          ),
        )
        .where(eq(components.name, name))
        .limit(1);

      // Every refusal says which one it is. "Not allowed" sends a model round the same loop; naming
      // the cause lets it either pick a different component or tell the person what to change.
      if (!row) {
        return {
          allowed: false,
          reason: `There is no component called ${name} in this deployment. Answer in prose instead.`,
        };
      }
      if (!row.published || !row.description) {
        return {
          allowed: false,
          reason: `${row.title} is not published in this deployment, so no Bot may use it. Answer in prose instead.`,
        };
      }
      if (row.withheldFrom) {
        return {
          allowed: false,
          reason: `${row.title} has been withheld from this Bot in this deployment, though other Bots may use it. Answer in prose instead.`,
        };
      }
      return { allowed: true, description: row.description };
    },

    async grant(name, agentId) {
      await requireComponent(name);
      await database
        .delete(componentExclusions)
        .where(
          and(
            eq(componentExclusions.componentName, name),
            eq(componentExclusions.agentId, agentId),
          ),
        );
    },

    async revoke(name, agentId, by) {
      await requireComponent(name);
      await database
        .insert(componentExclusions)
        .values({ componentName: name, agentId, withheldBy: by })
        // Withholding twice must not move the date.
        .onConflictDoNothing();
    },

    async publish(name, by) {
      const row = await requireComponent(name);
      if (row.kind === "sandboxed") {
        throw new SandboxedPublicationRequiredError(name);
      }
      await database
        .update(components)
        .set({
          // Promotes the draft, which is the whole of what publishing means here.
          publishedDescription: row.draftDescription,
          published: true,
          publishedAt: new Date(),
          updatedBy: by,
          updatedAt: new Date(),
        })
        .where(eq(components.name, name));
    },

    async unpublish(name, by) {
      const row = await requireComponent(name);
      if (row.kind === "sandboxed") {
        throw new SandboxedPublicationRequiredError(name);
      }
      await database
        .update(components)
        .set({ published: false, updatedBy: by, updatedAt: new Date() })
        // Grants are left alone. Unpublishing is "nobody may use this for now", not "forget who was
        // trusted with it", clearing them would silently destroy an administrator's work and make
        // re-publishing a re-grant of everything.
        .where(eq(components.name, name));
    },

    async grantFunction(name, functionName, by) {
      await requireComponent(name);
      await database
        .insert(componentFunctions)
        .values({ componentName: name, functionName, grantedBy: by })
        .onConflictDoNothing();
    },

    async grantFunctions(name, functionNames, by) {
      if (functionNames.length === 0) return [];
      await requireComponent(name);
      const given = await database
        .insert(componentFunctions)
        .values(
          functionNames.map((functionName) => ({
            componentName: name,
            functionName,
            grantedBy: by,
          })),
        )
        .onConflictDoNothing()
        .returning({ functionName: componentFunctions.functionName });
      return given.map((row) => row.functionName);
    },

    async revokeFunction(name, functionName) {
      // Check existence first so revoking on an unknown component answers 404 rather than a silent no-op.
      await requireComponent(name);
      await database
        .delete(componentFunctions)
        .where(
          and(
            eq(componentFunctions.componentName, name),
            eq(componentFunctions.functionName, functionName),
          ),
        );
    },

    async mayCall(name, functionName) {
      const [row] = await database
        .select({ granted: componentFunctions.functionName })
        .from(componentFunctions)
        .where(
          and(
            eq(componentFunctions.componentName, name),
            eq(componentFunctions.functionName, functionName),
          ),
        )
        .limit(1);
      // A row is the permission. No row, no call, including for a component nobody has granted
      // anything, which is every component the moment it is added.
      return Boolean(row);
    },

    async callFunction(functionName, args) {
      const fn = dataFunction(functionName);
      // Unreachable through the route, which resolves the function before asking about permission.
      // Kept because a store that runs whatever name it is handed is one refactor away from being the
      // hole this whole file exists to close.
      if (!fn) throw new ComponentNotFoundError(functionName);
      return fn.run(database, args);
    },

    async saveDraft(name, description, by) {
      await requireComponent(name);
      await database
        .update(components)
        .set({
          draftDescription: description,
          updatedBy: by,
          updatedAt: new Date(),
        })
        .where(eq(components.name, name));
    },
  };
}
