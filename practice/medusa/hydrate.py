from pathlib import Path
import os,json
base=Path('native').resolve()
for record in json.loads((base/'pg-symlinks.json').read_text()):
    source,target=[Path(record[k]) for k in ('source','target')]
    assert source.resolve().is_relative_to(base) and target.resolve().is_relative_to(base)
    target.symlink_to(os.path.relpath(source,target.parent))
