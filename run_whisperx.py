import sys
import torch
import os

# --- MONKEY PATCH START ---
# 1. Capture the original function immediately
original_torch_load = torch.load

def safe_load_wrapper(*args, **kwargs):
    # FORCE weights_only to False
    # This overrides any internal library that tries to enable it
    kwargs['weights_only'] = False
    return original_torch_load(*args, **kwargs)

# 2. Apply the patch globally
torch.load = safe_load_wrapper
# --- MONKEY PATCH END ---

# 2b. Ensure SSL certs are available for model downloads
try:
    import certifi
    os.environ.setdefault("SSL_CERT_FILE", certifi.where())
except Exception:
    pass

# 3. Import WhisperX AFTER patching
from whisperx.__main__ import cli

if __name__ == "__main__":
    sys.exit(cli())