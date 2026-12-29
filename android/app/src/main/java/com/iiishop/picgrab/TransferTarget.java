package com.iiishop.picgrab;

import java.io.IOException;
import java.io.InputStream;

/**
 * Seam between the offline transfer queue (TransferEngine) and a concrete computer transport (e.g. SMB over Tailscale).
 */
interface TransferTarget {
    enum FailureKind {
        OFFLINE,
        AUTH_FAILED,
        ACCESS_DENIED,
        INVALID_TARGET,
        VERIFY_FAILED,
        SOURCE_MISSING,
        IO_ERROR
    }

    final class TransferException extends IOException {
        final FailureKind kind;
        final String userMessage;

        TransferException(FailureKind kind, String userMessage) {
            super(userMessage);
            this.kind = kind;
            this.userMessage = userMessage;
        }

        TransferException(FailureKind kind, String userMessage, Throwable cause) {
            super(userMessage, cause);
            this.kind = kind;
            this.userMessage = userMessage;
        }
    }

    final class WriteReceipt {
        final boolean verified;
        final String remotePath;
        final boolean deduplicated;
        final long writtenBytes;

        WriteReceipt(boolean verified, String remotePath, boolean deduplicated, long writtenBytes) {
            this.verified = verified;
            this.remotePath = remotePath;
            this.deduplicated = deduplicated;
            this.writtenBytes = writtenBytes;
        }
    }

    @FunctionalInterface
    interface ContentOpener {
        InputStream open(String storedUri, String sourceUri) throws IOException;
    }

    WriteReceipt writeVerified(
            String jobId,
            String relativeDir,
            String fileName,
            String sha256,
            long expectedBytes,
            InputStream content) throws TransferException;
}
