import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { parse as parseYaml } from "yaml";
import { DEPLOYMENT_ROUTES } from "../computer/deployment-routes";
import {
  type LoadedTenantPackage,
  type PackageAgentFile,
  type PackageFiles,
  type TenantAgent,
  type TenantPackage,
  type TenantSkill,
  validateThemeCss,
} from "./types";

export { validateThemeCss };

function asRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asList(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be a list`);
  return value;
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
}

function agentTitle(value: unknown): string {
  if (typeof value !== "string" || value.trim().length > 120) {
    throw new Error("agent.title must be text of 120 characters or fewer");
  }
  return value.trim();
}

function stringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${name} must be an array of strings`);
  }
  return value;
}

function yaml(value: string, filename: string): Record<string, unknown> {
  try {
    return asRecord(parseYaml(value), filename);
  } catch (error) {
    throw new Error(
      `${filename} is invalid: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
}

export function expandEnvironment(
  value: string,
  filename: string,
  environment: Record<string, string | undefined> = process.env,
): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_, name: string, fallback: string | undefined) => {
      const resolved = environment[name];
      if (resolved !== undefined && resolved !== "") return resolved;
      if (fallback !== undefined) return fallback;
      throw new Error(
        `${filename} refers to \${${name}}, which is not set in this environment.`,
      );
    },
  );
}

function parseAgents(
  values: unknown[],
  source: string,
  _omittedAgentIds: Set<string>,
): TenantAgent[] {
  return values.flatMap((value) => {
    const agent = asRecord(value, "agent");
    if (agent.type !== "built-in") {
      throw new Error(`${source}: agent.type must be built-in`);
    }
    const id = requiredString(agent.id, "agent.id");
    if (DEPLOYMENT_ROUTES.has(id)) {
      throw new Error(
        `${source}: agent.id "${id}" is reserved for a deployment route and cannot name a Bot`,
      );
    }
    if (isPersonBrowserId(id)) {
      throw new Error(
        `${source}: agent.id "${id}" is the shape of a person's Supabots browser and cannot name a Bot`,
      );
    }
    return [
      {
        id,
        name: requiredString(agent.name, "agent.name"),
        title: agentTitle(agent.title),
        roleDescription: requiredString(
          agent.role_description,
          "agent.role_description",
        ),
        avatarSeed:
          agent.avatar_seed === undefined
            ? undefined
            : requiredString(agent.avatar_seed, "agent.avatar_seed"),
        type: "built_in",
        configuration: {
          systemPrompt: requiredString(
            agent.system_prompt,
            "agent.system_prompt",
          ),
        },
        skills:
          agent.skills === undefined || agent.skills === null
            ? []
            : stringArray(agent.skills, "agent.skills"),
      },
    ];
  });
}

function collectAgents(
  agentsYaml: Record<string, unknown>,
  agentFiles: PackageAgentFile[],
  omittedAgentIds: Set<string>,
): TenantAgent[] {
  const agents = parseAgents(
    asList(agentsYaml.agents, "agents.yaml agents"),
    "agents.yaml",
    omittedAgentIds,
  );
  const declaredIn = new Map<string, string>();
  for (const agent of agents) {
    if (declaredIn.has(agent.id)) {
      throw new Error(`agent "${agent.id}" is declared twice in agents.yaml`);
    }
    declaredIn.set(agent.id, "agents.yaml");
  }
  for (const file of agentFiles) {
    const source = `agents/${file.filename}`;
    const document = yaml(file.contents, source);
    const values =
      document.agents === undefined
        ? [document]
        : asList(document.agents, `${source} agents`);
    for (const agent of parseAgents(values, source, omittedAgentIds)) {
      const existing = declaredIn.get(agent.id);
      if (existing) {
        throw new Error(
          `agent "${agent.id}" is declared in both ${existing} and ${source}`,
        );
      }
      declaredIn.set(agent.id, source);
      agents.push(agent);
    }
  }
  return agents;
}

function parseTenantSkills(value: unknown): TenantSkill[] {
  if (value === undefined || value === null) return [];
  const slugs = new Set<string>();
  return asList(value, "skills.yaml skills").map((entry) => {
    const skill = asRecord(entry, "skill");
    const slug = requiredString(skill.slug, "skill.slug");
    if (slugs.has(slug)) {
      throw new Error(`skill "${slug}" is declared twice in skills.yaml`);
    }
    slugs.add(slug);
    if (!/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/.test(slug)) {
      throw new Error(
        `skill.slug "${slug}" must be lowercase letters, digits and hyphens, 2 to 40 characters, starting and ending with a letter or digit`,
      );
    }
    const tools =
      skill.tools === undefined || skill.tools === null
        ? []
        : stringArray(skill.tools, "skill.tools").map((ref) => {
            if (!/^[^/\s]+\/[^/\s]+$/.test(ref)) {
              throw new Error(
                `skill.tools entry "${ref}" must be in the form serverId/toolName`,
              );
            }
            return ref;
          });
    return {
      slug,
      title: requiredString(skill.title, "skill.title"),
      summary: requiredString(skill.summary, "skill.summary"),
      instructions: requiredString(skill.instructions, "skill.instructions"),
      tools,
    };
  });
}

export function validateTenantPackage(files: PackageFiles): TenantPackage {
  if (files.themeCss.trim()) validateThemeCss(files.themeCss);
  const brand = yaml(files.brand, "brand.yaml");
  const agentsYaml = yaml(files.agents, "agents.yaml");
  const channelsYaml = yaml(files.channels, "channels.yaml");
  const modelYaml = yaml(files.model, "model.yaml");
  const knowledgeYaml = yaml(files.knowledge, "knowledge.yaml");
  const skillsYaml = files.skills?.trim()
    ? yaml(files.skills, "skills.yaml")
    : {};
  const tenant = asRecord(brand.tenant, "brand.tenant");
  const skin =
    brand.skin === undefined ? undefined : asRecord(brand.skin, "brand.skin");
  const omittedAgentIds = new Set<string>();
  const agents = collectAgents(
    agentsYaml,
    files.agentFiles ?? [],
    omittedAgentIds,
  );
  const agentIds = new Set(agents.map((agent) => agent.id));
  for (const id of agentIds) omittedAgentIds.delete(id);

  const packageSkills = parseTenantSkills(skillsYaml.skills);
  const skillSlugs = new Set(packageSkills.map((skill) => skill.slug));
  for (const agent of agents) {
    const named = new Set<string>();
    for (const slug of agent.skills) {
      if (named.has(slug)) {
        throw new Error(`agent "${agent.id}" names skill "${slug}" twice`);
      }
      named.add(slug);
      if (!skillSlugs.has(slug)) {
        throw new Error(
          `agent "${agent.id}" names skill "${slug}", which this package does not ship`,
        );
      }
    }
  }

  const channelIds = new Set<string>();
  const channels = asList(channelsYaml.channels, "channels.yaml channels").map(
    (value) => {
      const channel = asRecord(value, "channel");
      const id = requiredString(channel.id, "channel.id");
      if (channelIds.has(id)) {
        throw new Error(`channel "${id}" is declared twice in channels.yaml`);
      }
      channelIds.add(id);
      const permittedAgents = stringArray(
        channel.permitted_agents,
        "channel.permitted_agents",
      ).filter((agentId) => !omittedAgentIds.has(agentId));
      if (new Set(permittedAgents).size !== permittedAgents.length) {
        throw new Error(`channel "${id}" lists the same agent twice`);
      }
      for (const agentId of permittedAgents) {
        if (!agentIds.has(agentId)) {
          throw new Error(`channel references unknown agent "${agentId}"`);
        }
      }
      return {
        id,
        name: requiredString(channel.name, "channel.name"),
        description: requiredString(channel.description, "channel.description"),
        permittedAgents,
        allowedGroups: stringArray(
          channel.allowed_groups,
          "channel.allowed_groups",
        ),
      };
    },
  );

  const model = asRecord(modelYaml.model, "model");
  if (model.provider !== "openai" && model.provider !== "anthropic") {
    throw new Error("model.provider must be openai or anthropic");
  }
  const sources = asList(knowledgeYaml.sources, "knowledge.yaml sources").map(
    (value) => {
      const source = asRecord(value, "knowledge source");
      if (
        source.type !== "google-drive" &&
        source.type !== "microsoft-onedrive"
      ) {
        throw new Error("knowledge source type is not supported");
      }
      return {
        type: source.type,
        roots: stringArray(source.roots, "source.roots"),
      } as { type: "google-drive" | "microsoft-onedrive"; roots: string[] };
    },
  );

  const tenantId = requiredString(tenant.id, "tenant.id");
  const formerTenantIds =
    tenant.former_ids === undefined
      ? []
      : stringArray(tenant.former_ids, "tenant.former_ids");
  for (const formerId of formerTenantIds) {
    requiredString(formerId, "tenant.former_ids[]");
    if (formerId === tenantId) {
      throw new Error(
        `tenant.former_ids names "${formerId}", which is this package's own tenant.id`,
      );
    }
  }

  return {
    tenantId,
    formerTenantIds,
    productName: requiredString(tenant.product_name, "tenant.product_name"),
    stylesheet: skin
      ? requiredString(skin.stylesheet, "skin.stylesheet")
      : null,
    agents,
    omittedAgentIds: [...omittedAgentIds],
    channels,
    model: {
      provider: model.provider,
      credentialSecretRef: requiredString(
        model.credential_secret_ref,
        "model.credential_secret_ref",
      ),
      defaultModel: requiredString(model.default_model, "model.default_model"),
    },
    knowledgeSources: sources,
    skills: packageSkills,
    themeCss: files.themeCss,
  };
}

async function readAgentFiles(sourcePath: string): Promise<PackageAgentFile[]> {
  const directory = join(sourcePath, "agents");
  const entries = await readdir(directory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    },
  );
  const filenames = entries
    .filter((entry) => entry.endsWith(".yaml") || entry.endsWith(".yml"))
    .sort();
  return await Promise.all(
    filenames.map(async (filename) => ({
      filename,
      contents: expandEnvironment(
        await readFile(join(directory, filename), "utf8"),
        `agents/${filename}`,
      ),
    })),
  );
}

export async function loadTenantPackage(
  sourcePath: string,
): Promise<LoadedTenantPackage> {
  const filenames = [
    "brand.yaml",
    "agents.yaml",
    "channels.yaml",
    "model.yaml",
    "knowledge.yaml",
  ] as const;
  const contents = await Promise.all(
    filenames.map(async (filename) =>
      expandEnvironment(
        await readFile(join(sourcePath, filename), "utf8"),
        filename,
      ),
    ),
  );
  const [brand, agents, channels, model, knowledge] = contents;
  const themeCss = await readFile(join(sourcePath, "theme.css"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    },
  );
  const skills = await readFile(join(sourcePath, "skills.yaml"), "utf8")
    .then((file) => expandEnvironment(file, "skills.yaml"))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
  const agentFiles = await readAgentFiles(sourcePath);
  const tenantPackage = validateTenantPackage({
    brand,
    agents,
    channels,
    model,
    knowledge,
    skills,
    agentFiles,
    themeCss,
  });

  return {
    ...tenantPackage,
    sourcePath,
    checksum: createHash("sha256")
      .update(
        [
          ...contents,
          skills,
          ...agentFiles.map((file) => `${file.filename}\n${file.contents}`),
        ].join("\n"),
      )
      .digest("hex"),
  };
}
