/**
 * The scripts the installer runs on the host. They ship inside the (signed) build as plain text and are pushed over
 * SSH; nothing is downloaded from the internet to get them. They are the same files that live in deploy/, so the
 * manual path and the app path cannot drift apart.
 */
import installScript from "../../../../deploy/installer/gora-install.sh?raw"
import composeUniversal from "../../../../deploy/installer/compose.universal.yml?raw"
import pairHelperInstaller from "../../../../deploy/host/install-pair-helper.sh?raw"
import pairHelper from "../../../../deploy/host/gora-pair-helper.py?raw"
import pairHelperService from "../../../../deploy/host/gora-pair-helper.service?raw"
import enrollCommand from "../../../../deploy/host/gora-enroll?raw"

export interface InstallerAssets {
  script: string
  compose: string
  /** File name inside /var/lib/gora-installer/host -> content (the layout install-pair-helper.sh expects). */
  host: Record<string, string>
}

export function bundledAssets(): InstallerAssets {
  return {
    script: installScript,
    compose: composeUniversal,
    host: {
      "install-pair-helper.sh": pairHelperInstaller,
      "gora-pair-helper.py": pairHelper,
      "gora-pair-helper.service": pairHelperService,
      "gora-enroll": enrollCommand,
    },
  }
}
