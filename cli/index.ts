#!/usr/bin/env bun
import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { Command } from "commander";
import * as p from "@clack/prompts";
import pc from "picocolors";
import {
  saveSession,
  linkProject,
  setCurrentProject,
  getProjectConfig,
  getLinkedProjects,
  requireProjectConfig,
  ensureDirs,
  deleteSession,
  GLOBAL_CONFIG_DIR,
} from "./src/utils/config";
import { assertEnvironment } from "./src/utils/environment";
import { api } from "./src/utils/api";

import { version } from "./package.json";

const program = new Command();
program
  .name("synkrypt")
  .description("DenV CLI — Developer tools")
  .version(version);

program
  .command("login")
  .description("Authenticate your CLI with DenV")
  .option("-e, --email <email>", "User email")
  .option("-p, --password <password>", "User password")
  .action(async (options) => {
    p.intro(`${pc.bgCyan(pc.black(" synkrypt auth "))}`);

    let email = options.email;
    let password = options.password;

    if (!email) {
      email = (await p.text({
        message: "📧 Email:",
        placeholder: "you@example.com",
        validate: (value) => {
          if (!value) return "Email is required";
          if (!value.includes("@")) return "Invalid email format";
        },
      })) as string;
    }

    if (!password) {
      password = (await p.password({
        message: "🔐 Password:",
        mask: "•",
        validate: (value) => {
          if (!value) return "Password is required";
        },
      })) as string;
    }

    if (p.isCancel(email) || p.isCancel(password)) {
      p.outro("Authentication cancelled.");
      process.exit(0);
    }

    const s = p.spinner();
    s.start("Authenticating with DenV...");

    try {
      // Login ignores normal session fetching, so we intercept the Set-Cookie token
      const BASE_URL =
        process.env.SYNKRYPT_SERVER_URL ||
        "https://synkrypt.abhilaksharora.com/api";
      const res = await fetch(`${BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      if (!res.ok) {
        const body = await res.text();
        let err = body || `HTTP ${res.status}`;
        try {
          const data = JSON.parse(body);
          if (data.error) err = data.error;
        } catch {}
        throw new Error(err);
      }

      const cookie = res.headers.get("set-cookie");
      const match = cookie?.match(/synkrypt_session=([^;]+)/);
      if (!match || !match[1]) throw new Error("No session token returned.");

      saveSession(match[1]);
      s.stop("Authenticated successfully.");
      p.outro(pc.green("Welcome back to DenV!"));
    } catch (err: any) {
      s.stop("Authentication failed.");
      p.note(err.message, "Error");
      p.outro("Please try again or contact support.");
    }
  });

program
  .command("use <projectKey>")
  .description("Link current directory to a project")
  .action(async (projectKey) => {
    try {
      const data = (await api.getProjectByKey(projectKey)) as any;
      ensureDirs();
      linkProject({
        projectKey,
        projectId: data.project.id,
        name: data.project.name,
      });

      console.log(` Project linked: ${data.project.name}`);
      console.log(`📂 Current workspace project set to '${data.project.name}' (${data.project.id})`);
    } catch (err: any) {
      console.error(` Failed to link project: ${err.message}`);
    }
  });

program
  .command("pull")
  .description("Pull viewable secrets into a local .env file")
  .requiredOption("-e, --env <env>", "Environment (dev, staging, prod)")
  .action(async (options) => {
    assertEnvironment(options.env);
    const config = requireProjectConfig();

    try {
      const secretsData = (await api.pullSecrets(config.projectId, options.env)) as any;

      let lines: string[] = [];
      for (const [key, val] of Object.entries(secretsData.secrets)) {
        lines.push(`${key}=${val}`);
      }

      fs.writeFileSync(".env", lines.join("\n") + "\n");
      console.log(` Wrote ${lines.length} viewable secrets to .env`);
      console.log(
        `⚠️  Note: Restricted secrets (can_view=false) are omitted. Use 'run' to inject them.`,
      );
    } catch (err: any) {
      console.error(` Failed to pull secrets: ${err.message}`);
    }
  });

program
  .command("push [file]")
  .description("Push local variables into a DenV project environment")
  .requiredOption("-e, --env <env>", "Environment (dev, staging, prod)")
  .option("-p, --personal", "Push as personal secrets (only visible to you)")
  .action(async (file, options) => {
    assertEnvironment(options.env);
    const config = requireProjectConfig();
    const filePath = file || ".env";

    if (!fs.existsSync(filePath)) {
      console.error(` Error: File ${filePath} not found.`);
      process.exit(1);
    }

    try {
      const content = fs.readFileSync(filePath, "utf8");
      const lines = content.split(/\r?\n/);
      const secrets: { key: string; value: string; type: string }[] = [];

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;

        const match = trimmed.match(/^([^=]+)=(.*)$/);
        if (!match || !match[1]) continue;

        const key = match[1].trim();
        let value = (match[2] || "").trim();

        // Strip quotes if present
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }

        secrets.push({ key, value, type: "env" });
      }

      if (secrets.length === 0) {
        console.log(" No valid environment variables found to push.");
        return;
      }

      await api.bulkUpsertSecrets(config.projectId, {
        environment: options.env,
        secrets,
        isPersonal: !!options.personal,
      });

      console.log(
        ` Successfully pushed ${secrets.length} secrets to '${options.env}' environment.`,
      );
    } catch (err: any) {
      console.error(` Failed to push secrets: ${err.message}`);
    }
  });

program
  .command("logout")
  .description("Clear the local session and logout from the server")
  .action(async () => {
    deleteSession();
    console.log(" Logged out successfully. Local session cleared.");
  });

program
  .command("whoami")
  .description("Display the current logged-in user identity")
  .action(async () => {
    try {
      const data = (await api.getMe()) as any;
      console.log(`\n👤 ${data.user.name.toUpperCase()} (${data.user.email})`);
      console.log(`🔑 Role: ${data.user.role}`);
      console.log("───────────────────────────────────\n");
    } catch (err: any) {
      console.error(` Identification failed: ${err.message}`);
    }
  });

program
  .command("run")
  .description(
    "Inject ALL secrets into the process environment and run a command",
  )
  .requiredOption("-e, --env <env>", "Environment (dev, staging, prod)")
  .argument("<cmd...>", "Command to run")
  .action(async (cmdArgs, options) => {
    assertEnvironment(options.env);
    const config = requireProjectConfig();

    try {
      const secretsData = (await api.runSecrets(config.projectId, options.env)) as any;

      const injectedEnv = {
        ...process.env,
        ...secretsData.secrets,
        SYNKRYPT_START_TIME: Date.now().toString(),
      };

      console.log(
        `🚀 Injecting ${Object.keys(secretsData.secrets).length} secrets and starting process...`,
      );

      const [command, ...args] = cmdArgs;
      const child = spawn(command, args, {
        stdio: ["inherit", "pipe", "pipe"],
        env: injectedEnv,
        shell: true,
      });

      const restrictedValues = (secretsData.restrictedValues || []) as string[];

      const mask = (data: Buffer) => {
        let str = data.toString();
        for (const val of restrictedValues) {
          if (!val || val.length < 3) continue;
          const escaped = val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(escaped, "g");
          str = str.replace(re, "[SYNKRYPT_RESTRICTED]");
        }
        return str;
      };

      child.stdout?.on("data", (data) => {
        process.stdout.write(mask(data));
      });

      child.stderr?.on("data", (data) => {
        process.stderr.write(mask(data));
      });

      child.on("exit", (code) => {
        process.exit(code ?? 0);
      });
    } catch (err: any) {
      console.error(` Failed to run command: ${err.message}`);
    }
  });

const contextCommand = program
  .command("context")
  .description("Manage workspace project context");

contextCommand
  .command("use <projectId>")
  .description("Switch the active workspace project")
  .action((projectId) => {
    try {
      setCurrentProject(projectId);
      const project = getLinkedProjects()[projectId];
      const projectName = project?.name ? ` '${project.name}'` : "";
      console.log(` Active project set to${projectName} (${projectId})`);
    } catch (err: any) {
      console.error(` Failed to switch context: ${err.message}`);
    }
  });

contextCommand
  .command("list")
  .description("List all linked workspace projects")
  .action(() => {
    const projects = getLinkedProjects();
    const currentProjectId = getProjectConfig()?.currentProjectId;

    if (!Object.keys(projects).length) {
      console.log("No projects linked. Use 'synkrypt use <projectKey>' to link a project.");
      return;
    }

    console.log("Linked workspace projects:");
    for (const [projectId, project] of Object.entries(projects)) {
      const status = projectId === currentProjectId ? "* current" : "";
      const projectKeyLabel = project.projectKey ? ` [key=${project.projectKey}]` : "";
      console.log(
        `- ${project.name || projectId} (${projectId})${projectKeyLabel} ${status}`.trim(),
      );
    }
  });

contextCommand
  .command("current")
  .description("Show the current active workspace project")
  .action(() => {
    const project = requireProjectConfig();
    console.log(`Current project: ${project.name || project.projectId} (${project.projectId})`);
  });

program
  .command("update")
  .description("Update the DenV CLI to the latest version")
  .option("-v, --version <version>", "Install a specific CLI version")
  .action((options) => {
    const isWindows = process.platform === "win32";
    const installBase =
      process.env.SYNKRYPT_INSTALL_BASE_URL || "https://synkrypt.abhilaksharora.com";
    const versionParam = options.version
      ? `?version=${encodeURIComponent(options.version)}`
      : "";
    const installScript = isWindows
      ? `${installBase}/install.ps1${versionParam}`
      : `${installBase}/install.sh${versionParam}`;

    console.log(`Running installer from ${installScript}...`);

    const cmd = isWindows
      ? `powershell -ExecutionPolicy Bypass -Command "irm ${installScript} | iex"`
      : `curl -fsSL ${installScript} | bash`;

    const child = spawn(cmd, {
      shell: true,
      stdio: "inherit",
    });

    child.on("error", (err: Error) => {
      console.error(`\nUpdate command failed to execute: ${err.message}`);
      process.exit(1);
    });

    child.on("exit", (code) => {
      if (code !== 0) {
        console.error(
          "\nUpdate failed. Ensure you have network access and the installer URL is reachable.",
        );
      } else {
        console.log("CLI update completed.");
      }
      process.exit(code ?? 0);
    });
  });

program
  .command("version")
  .description("Show the current Synkrypt CLI version")
  .action(() => {
    console.log(version);
  });

program
  .command("uninstall")
  .description("Remove the DenV CLI from your system")
  .option(
    "--purge",
    "Also remove all local configuration and session data (~/.synkrypt)",
  )
  .action((options) => {
    const isWindows = process.platform === "win32";
    const binaryPath = isWindows
      ? path.join(os.homedir(), ".synkrypt", "bin", "synkrypt.exe")
      : "/usr/local/bin/synkrypt";

    console.log("Preparing to uninstall DenV...");

    if (options.purge) {
      console.log(`Purging local configuration at ${GLOBAL_CONFIG_DIR}...`);
      try {
        if (fs.existsSync(GLOBAL_CONFIG_DIR)) {
          fs.rmSync(GLOBAL_CONFIG_DIR, { recursive: true, force: true });
          console.log("Local configuration cleared.");
        }
      } catch (err: any) {
        console.error(`Failed to clear local configuration: ${err.message}`);
      }
    }

    console.log(`Removing binary at ${binaryPath}...`);
    try {
      if (fs.existsSync(binaryPath)) {
        if (isWindows) {
          // On Windows, a running exe cannot delete itself directly.
          // Schedule deletion via a detached cmd process.
          const delCmd = spawn("cmd", ["/c", "ping", "127.0.0.1", "-n", "2", ">", "nul", "&&", "del", "/f", binaryPath], {
            detached: true,
            stdio: "ignore",
            shell: true,
          });
          delCmd.unref();
          console.log("DenV CLI has been uninstalled.");
        } else {
          fs.unlinkSync(binaryPath);
          console.log("DenV CLI has been uninstalled.");
        }
      } else {
        console.log(
          `Binary not found at ${binaryPath}. You may have installed it via another method (e.g., bun link).`,
        );
      }
    } catch (err: any) {
      console.error(`\nFailed to remove binary: ${err.message}`);
      if (isWindows) {
        console.error("Try running this command in an elevated PowerShell (Run as Administrator).");
      } else {
        console.error("Try running: sudo synkrypt uninstall");
      }
    }
  });

if (!process.argv.slice(2).length) {
  program.outputHelp();
} else {
  program.parse(process.argv);
}
