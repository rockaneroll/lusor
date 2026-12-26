package ai.lusor.local.shizuku;

interface IShellExitCallback {
    oneway void onEngineExited(int generation);
}
