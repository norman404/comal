import { buildBinary, BUILD_MODE, runCommand } from "./go.ts";
import { print } from "./output.ts";
import { appCommand, childEnv, goBuilds, SCRIPT, type Project } from "./project.ts";

export async function build(project: Project): Promise<boolean> {
  const env = childEnv(project);
  for (const goBuild of goBuilds(project)) {
    if (!(await buildBinary(project, goBuild, env, BUILD_MODE.RELEASE, (line) => print("go", line)))) {
      print("comal", goBuild.service + " build failed");
      return false;
    }
    print("comal", goBuild.service + " binary at " + goBuild.binary);
  }
  if (project.scripts.build === undefined) {
    return true;
  }
  const result = await runCommand(["/bin/sh", "-c", appCommand(project, SCRIPT.BUILD)], project.root, env);
  for (const line of result.output.split("\n").filter(Boolean)) {
    print("app", line);
  }
  if (result.exitCode !== 0) {
    print("comal", SCRIPT.BUILD + " failed with code " + result.exitCode);
    return false;
  }
  return true;
}

export async function routes(project: Project): Promise<boolean> {
  const env = childEnv(project);
  if (!(await buildBinary(project, project.minerva, env, BUILD_MODE.DEV, (line) => print("go", line)))) {
    print("comal", "minerva build failed");
    return false;
  }
  const result = await runCommand([project.minerva.binary, "routes"], project.root, env);
  process.stdout.write(result.output);
  return result.exitCode === 0;
}
