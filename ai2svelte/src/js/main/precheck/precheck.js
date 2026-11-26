import { evalTS } from "../../lib/utils/bolt";
import { version as pluginVersion } from "../../../shared/shared";
import { compareVersions, readFile, writeFile } from "../utils/utils";
import pluginFlags from "./flags.json?json";
import defaultAnimations from "../Tabs/data/animations.json?raw";
import JSON5 from "json5";

let userFlags = {};

function checkFlagsFile() {
  userFlags = readFile(".flags.json");
  console.log("User Flags:", userFlags);

  if (userFlags == null || Object.keys(userFlags).length == 0) {
    const success = writeFile(".flags.json", pluginFlags);
    if (success) {
      userFlags = readFile(".flags.json");
      console.log("Flags file created successfully.");
    }
  }
}

async function checkVersion() {
  let fileVersion = await evalTS("getVariable", "version");
  if (fileVersion == null || Object.keys(fileVersion).length === 0) {
    fileVersion = "1.0.1";
  } else {
    fileVersion = fileVersion.version;
  }

  console.log(
    `fileVersion: ${JSON.stringify(fileVersion)}, pluginVersion: ${pluginVersion}`,
  );

  let comparison = compareVersions(pluginVersion, fileVersion);

  //   if (Object.keys(userFlags).some((key) => userFlags[key] == false)) {
  let usersProfile = readFile("user-profiles.json");
  let usersDefaultProfile =
    usersProfile && Object.keys(usersProfile).length
      ? usersProfile.default
      : null;

  // fixes fixed to dynamic responsiveness issue
  if (
    compareVersions(pluginVersion, "1.0.2") >= 0 &&
    usersDefaultProfile &&
    usersDefaultProfile.responsiveness &&
    usersDefaultProfile.responsiveness === "fixed" &&
    userFlags &&
    userFlags["1.0.2"]?.fixedToDynamicResponsiveness == false
  ) {
    const response = confirm(
      "To align with internal standards, we suggest updating your default profile’s responsiveness setting from fixed to dynamic. Do you want to proceed with this change?",
    );

    if (response) {
      const newProfile = {
        ...usersDefaultProfile,
        responsiveness: "dynamic",
      };
      // keep every other saved profile; only replace the default
      usersProfile.default = newProfile;
      const success = writeFile("user-profiles.json", usersProfile);

      if (success) {
        alert(
          "Default profile updated successfully. Please run ai2svelte for this file with responsiveness: dynamic to apply the changes.",
        );
      }
    }

    console.log(userFlags["1.0.2"]?.fixedToDynamicResponsiveness);
    userFlags["1.0.2"].fixedToDynamicResponsiveness = true;
    writeFile(".flags.json", userFlags);
  }

  // fixes Pecorino II to Pecorino 2 shadow ID issue
  if (compareVersions(pluginVersion, "1.0.3") >= 0 && userFlags) {
    if (userFlags["1.0.3"] == undefined) {
      userFlags["1.0.3"] = {};
      let userShadows = readFile("user-shadows.json");

      if (userShadows) {
        let oldPecorino = userShadows.find((x) => x.id == "Pecorino II");

        if (oldPecorino) {
          oldPecorino.id = "Pecorino 2";
        }
        writeFile("user-shadows.json", userShadows);
      }

      userFlags["1.0.3"].fixedPecorino2ID = true;
      writeFile(".flags.json", userFlags);
    }
  }

  // fixes transform animations issue
  if (compareVersions(pluginVersion, "1.0.6") >= 0 && userFlags) {
    if (userFlags["1.0.6"] == undefined) {
      userFlags["1.0.6"] = {};
      let userAnimations = readFile("user-animations.json");
      let systemAnimations = JSON5.parse(defaultAnimations);

      if (userAnimations) {
        userAnimations.forEach((animation) => {
          if (
            typeof animation.definition === "string" &&
            animation.definition.includes("transform")
          ) {
            animation.definition =
              systemAnimations.find((a) => a.name === animation.name)
                ?.definition || animation.definition;
          }
        });

        writeFile("user-animations.json", userAnimations);
      }

      userFlags["1.0.6"].fixedAnimations = true;
      writeFile(".flags.json", userFlags);
    }
  }

  // removes deprecated html_output_extension from the default profile (.svelte is now the only supported output)
  if (compareVersions(pluginVersion, "1.0.9") >= 0 && userFlags) {
    if (userFlags["1.0.9"] == undefined) {
      userFlags["1.0.9"] = {};

      if (
        usersProfile &&
        usersProfile.default &&
        "html_output_extension" in usersProfile.default
      ) {
        delete usersProfile.default.html_output_extension;
        writeFile("user-profiles.json", usersProfile);
      }

      userFlags["1.0.9"].removedHtmlOutputExtension = true;
      writeFile(".flags.json", userFlags);
    }
  }

  // renames jpg_quality to image_quality in saved profiles (it now also drives webp),
  // and drops use_lazy_loader: before 1.0.10 it did nothing but defaulted to true,
  // so saved values are leftovers, not choices (it now really lazy-loads)
  if (compareVersions(pluginVersion, "1.0.10") >= 0 && userFlags) {
    if (userFlags["1.0.10"] == undefined) {
      userFlags["1.0.10"] = {};

      if (usersProfile) {
        let changed = false;
        Object.values(usersProfile).forEach((profile) => {
          if (!profile || typeof profile !== "object") return;
          if ("jpg_quality" in profile) {
            profile.image_quality ??= profile.jpg_quality;
            delete profile.jpg_quality;
            changed = true;
          }
          if ("use_lazy_loader" in profile) {
            delete profile.use_lazy_loader;
            changed = true;
          }
        });
        if (changed) writeFile("user-profiles.json", usersProfile);
      }

      userFlags["1.0.10"].renamedJpgQuality = true;
      writeFile(".flags.json", userFlags);
    }

    if (userFlags["1.0.10"].renamedPngTransparent !== true) {
      if (usersProfile) {
        let changed = false;
        Object.values(usersProfile).forEach((profile) => {
          if (!profile || typeof profile !== "object") return;
          if ("png_transparent" in profile) {
            if (!("image_transparent" in profile))
              profile.image_transparent = profile.png_transparent;
            delete profile.png_transparent;
            changed = true;
          }
        });
        if (changed && !writeFile("user-profiles.json", usersProfile)) {
          throw new Error(
            "Could not migrate image_transparent in saved profiles.",
          );
        }
      }

      userFlags["1.0.10"].renamedPngTransparent = true;
      writeFile(".flags.json", userFlags);
    }

    if (userFlags["1.0.10"].migratedOpaqueImageDefault !== true) {
      if (usersProfile?.default) {
        usersProfile.default.image_transparent = false;
        if (!writeFile("user-profiles.json", usersProfile)) {
          throw new Error(
            "Could not set image_transparent to false in the default profile.",
          );
        }
      }

      userFlags["1.0.10"].migratedOpaqueImageDefault = true;
      writeFile(".flags.json", userFlags);
    }

    // webp is the new default image_format; offer to switch a default profile still on the old jpg default.
    // Checks its own key (not the version group) so installs that already ran the 1.0.10 migration above still get it.
    if (userFlags["1.0.10"].migratedWebpDefault !== true) {
      if (usersProfile?.default?.image_format === "jpg") {
        const response = confirm(
          "webp is now the default image format. It's usually much smaller than jpg. Do you want to switch your default profile's image_format from jpg to webp?",
        );
        if (response) {
          usersProfile.default.image_format = "webp";
          writeFile("user-profiles.json", usersProfile);
        }
      }

      userFlags["1.0.10"].migratedWebpDefault = true;
      writeFile(".flags.json", userFlags);
    }

    // transform animations gained transform-box: fill-box, so they scale and
    // rotate around an :svg object's own centre. Updates only the presets the
    // user hasn't edited: their definition is the new one minus transform-box.
    if (userFlags["1.0.10"].addedTransformBox !== true) {
      const userAnimations = readFile("user-animations.json");
      const systemAnimations = JSON5.parse(defaultAnimations);
      let changed = false;

      if (Array.isArray(userAnimations)) {
        userAnimations.forEach((animation) => {
          const system = systemAnimations.find(
            (a) => a.name === animation.name,
          );
          if (
            system &&
            system.definition !== animation.definition &&
            system.definition.replaceAll("transform-box: fill-box;", "") ===
              animation.definition
          ) {
            animation.definition = system.definition;
            changed = true;
          }
        });
        if (changed) writeFile("user-animations.json", userAnimations);
      }

      userFlags["1.0.10"].addedTransformBox = true;
      writeFile(".flags.json", userFlags);
    }
  }

  if (comparison < 0) {
    alert(
      `This file was created with a newer version (v${fileVersion}) than the one you are currently using (v${pluginVersion}). Some features may not work as expected. Please update to the latest version for the best experience.`,
    );
  }
}

export async function precheck() {
  checkFlagsFile();
  await checkVersion();
}
