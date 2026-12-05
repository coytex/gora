import { describe, expect, it } from "vitest"
import { buildDockerGuide, isAgentDockerEnabled } from "../docker-guide"

const SOCK = "unix:///srv/gora/profile/docker/docker.sock"
const exists = () => true
const missing = () => false

describe("the server runtime guide", () => {
  it("is empty without DOCKER_HOST", () => {
    expect(buildDockerGuide({}, exists)).toBe("")
    expect(buildDockerGuide({ GORA_AGENT_DOCKER_ADDR: "172.21.0.1" }, exists)).toBe("")
  })
  it("is empty when the unix socket does not exist or DOCKER_HOST is not a socket or tcp URL", () => {
    expect(buildDockerGuide({ DOCKER_HOST: SOCK }, missing)).toBe("")
    expect(buildDockerGuide({ DOCKER_HOST: "ssh://root@host" }, exists)).toBe("")
    expect(isAgentDockerEnabled({ DOCKER_HOST: "unix://" }, exists)).toBe(false)
  })
  it("checks the path of the socket", () => {
    const seen: string[] = []
    buildDockerGuide({ DOCKER_HOST: SOCK }, (p) => (seen.push(p), true))
    expect(seen).toEqual(["/srv/gora/profile/docker/docker.sock"])
  })
  it("is on for an existing socket or a tcp URL, with the address and the port range filled in", () => {
    const env = { DOCKER_HOST: SOCK, GORA_AGENT_DOCKER_ADDR: "172.21.0.1", GORA_AGENT_DOCKER_PORTS: "20000-20999" }
    const text = buildDockerGuide(env, exists)
    expect(text.startsWith("# Server runtime")).toBe(true)
    expect(text).toContain('range 20000-20999 (ports: ["20000:3000"])')
    expect(text).toContain("http://172.21.0.1:<port>")
    expect(text).toContain("gora.keep=true")
    expect(buildDockerGuide({ DOCKER_HOST: "tcp://10.0.0.5:2375" }, missing)).toContain("# Server runtime")
  })
  it("omits the address and port bullet when the address is unset", () => {
    const text = buildDockerGuide({ DOCKER_HOST: SOCK, GORA_AGENT_DOCKER_PORTS: "20000-20999" }, exists)
    expect(text).toContain("# Server runtime")
    expect(text).not.toContain("Publish ports")
    expect(text).not.toContain("http://")
  })
})
