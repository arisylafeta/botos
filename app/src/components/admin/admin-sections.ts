import {
  type Icon,
  IconBrain,
  IconBuildingBank,
  IconBulb,
  IconCode,
  IconLayoutGrid,
  IconLockAccess,
  IconShieldCheck,
  IconUsers,
  IconUsersGroup,
  IconZoomQuestion,
} from "@tabler/icons-react";
import type { LinkOptions } from "@tanstack/react-router";
import { managePaths } from "@/lib/manage-paths";
import { primitive, VAULT } from "@/lib/primitives";

export type AdminEntry = {
  title: string;
  /** What the Admin overview says the page is for. The sidebar shows the title alone. */
  description: string;
  icon: Icon;
  linkOptions: LinkOptions;
};

export type AdminSection = { title: string; items: AdminEntry[] };

const team = managePaths("team");

/**
 * Admin's pages, grouped by the thing a Bot has that each one sets for everybody, in the fixed order
 * of `lib/primitives.ts`, then Vault, then the organization itself: its people and the teams they are
 * in, what they may do, and how they sign in. The sidebar and the overview both draw
 * this list, so the two can never disagree about where a page is.
 *
 * Conversations has no group: it is where work happens, not something to set. Memory has none
 * either, because there is nothing about it for an admin to set. Pages keep their addresses.
 */
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  {
    title: primitive("routines").label,
    items: [
      {
        title: primitive("routines").label,
        description:
          "Turn check-ins on or off, set their limits, and see how people respond.",
        icon: primitive("routines").icon,
        linkOptions: { to: "/admin/proactive" },
      },
    ],
  },
  {
    title: primitive("skills").label,
    items: [
      {
        title: primitive("skills").label,
        description: "Create reusable instructions people can run with /.",
        icon: primitive("skills").icon,
        linkOptions: team.skills(),
      },
      {
        title: "Automatic learning",
        description:
          "Review and publish the skills Supabots proposes from finished conversations.",
        icon: IconBulb,
        linkOptions: { to: "/admin/learning" },
      },
    ],
  },
  {
    title: primitive("apps").label,
    items: [
      {
        title: team.pluginsLabel,
        description: "Connect services and choose which Bots can use them.",
        icon: primitive("apps").icon,
        linkOptions: team.plugins(),
      },
      {
        title: "UI components",
        description: "Manage the components Bots display in conversations.",
        icon: IconLayoutGrid,
        linkOptions: { to: "/admin/components" },
      },
      {
        title: "Playground",
        description: "Write a component and watch it render as you type.",
        icon: IconCode,
        linkOptions: { to: "/admin/playground" },
      },
    ],
  },
  {
    title: primitive("computer").label,
    items: [
      {
        title: "Computers",
        description:
          "Manage the computers that run Bot tools and where they can connect.",
        icon: primitive("computer").icon,
        linkOptions: team.computers(),
      },
    ],
  },
  {
    title: primitive("approvals").label,
    items: [
      {
        title: primitive("approvals").label,
        description: "Choose which actions require approval for members’ Bots.",
        icon: primitive("approvals").icon,
        linkOptions: { to: "/admin/approvals" },
      },
      {
        title: "Boundaries",
        description: "Define actions that no Bot may take.",
        icon: IconShieldCheck,
        linkOptions: { to: "/admin/boundaries" },
      },
      {
        /* Which of the two above, or Permissions, decides an action: they are what it asks about. */
        title: "What would happen",
        description: "Ask what Supabots would do if a Bot took an action.",
        icon: IconZoomQuestion,
        linkOptions: { to: "/admin/what-if" },
      },
    ],
  },
  {
    title: primitive("activity").label,
    items: [
      {
        title: team.auditLabel,
        description:
          "Review what Bots and people did, and record Bots' commands.",
        icon: primitive("activity").icon,
        linkOptions: team.audit(),
      },
    ],
  },
  {
    title: VAULT.label,
    items: [
      {
        title: team.credentialsLabel,
        description: "Manage this organization’s keys and tokens.",
        icon: VAULT.icon,
        linkOptions: team.credentials(),
      },
    ],
  },
  {
    title: "Organization",
    items: [
      {
        title: "People",
        description: "Review members, manage admin roles, and remove access.",
        icon: IconUsers,
        linkOptions: { to: "/admin/people" },
      },
      {
        title: "Teams",
        description: "Put people in teams, and give a team its own Bots.",
        icon: IconUsersGroup,
        /* Everybody's page, outside Admin: an admin does there what the server lets an admin do. */
        linkOptions: { to: "/teams" },
      },
      {
        title: "Permissions",
        description:
          "Choose what people may do with Bots, for everyone or per group.",
        icon: IconLockAccess,
        linkOptions: { to: "/admin/permissions" },
      },
      {
        title: "Identity providers",
        description: "Set up your company’s sign-in provider and require SSO.",
        icon: IconBuildingBank,
        linkOptions: { to: "/admin/identity-providers" },
      },
      {
        title: "Providers",
        description:
          "See which provider serves your Bots and choose their models.",
        icon: IconBrain,
        linkOptions: { to: "/admin/providers" },
      },
    ],
  },
];
