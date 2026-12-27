param(
  [Parameter(Mandatory)] [ValidatePattern('^[a-zA-Z0-9_.@-]+$')] [string] $SshTarget,
  [ValidateRange(1,65535)] [int] $SshPort = 22,
  [ValidateRange(1,65535)] [int] $BackendPort = 19993
)
$ErrorActionPreference = 'Stop'
if ($SshTarget.StartsWith('-')) { throw 'Invalid SSH target.' }
$ssh = (Get-Command ssh.exe -CommandType Application -ErrorAction Stop).Source
& $ssh -N -T -p $SshPort -o BatchMode=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -L "127.0.0.1:19993:127.0.0.1:$BackendPort" -- $SshTarget
exit $LASTEXITCODE
