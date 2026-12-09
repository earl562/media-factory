import "./styles.css"

if (location.pathname.replace(/\/$/u, "") === "/workspace") {
  void import("./workspace")
} else {
  void import("./app")
}
