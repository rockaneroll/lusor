package ai.lusor.local.adb;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;

public interface ShellTransport extends Closeable {
    String exec(String command) throws IOException;

    void execIn(String command, InputStream stdin) throws IOException;

    @Override
    void close();
}
