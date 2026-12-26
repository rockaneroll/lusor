package ai.lusor.local.shizuku;

import ai.lusor.local.shizuku.IShellExitCallback;

// Runs inside the Shizuku user-service process (uid 2000 when Shizuku runs
// through ADB). 16777114 is the transaction id Shizuku reserves for destroy.
interface ILocalShellService {
    void destroy() = 16777114;
    String dexSha256() = 1;
    boolean stageDex(in byte[] dexBytes) = 2;
    boolean startEngine() = 3;
    String sendEngineRequest(String jsonLine, int timeoutMs) = 4;
    void stopEngine() = 5;
    boolean isEngineRunning() = 6;
    void setExitCallback(IShellExitCallback callback) = 7;
    int engineGeneration() = 8;
}
