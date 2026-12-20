cask "restura" do
  version "1.27.0"
  sha256 "a9ed77669d71afa3235d7da6d93fa8962f53ada678ff47bf3c475a8383fa84e7"

  url "https://github.com/dipjyotimetia/restura/releases/download/v#{version}/Restura-#{version}-arm64.dmg",
      verified: "github.com/dipjyotimetia/restura/"
  name "Restura"
  desc "Local-first API client for HTTP, GraphQL, gRPC, WebSocket, Kafka, MQTT and MCP"
  homepage "https://restura.dev/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: ">= :monterey"

  app "Restura.app"

  zap trash: [
    "~/Library/Application Support/Restura",
    "~/Library/Logs/Restura",
    "~/Library/Preferences/com.dipjyotimetia.restura.plist",
    "~/Library/Saved Application State/com.dipjyotimetia.restura.savedState",
  ]
end
