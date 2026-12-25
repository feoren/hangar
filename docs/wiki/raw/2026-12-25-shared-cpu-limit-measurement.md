# Shared CPU limit over nested Job Objects, measured 2026-12-25

Platform: Windows 11 Pro 10.0.26300, 24 logical processors, other work running at the same time.

Setup: one outer job without limits; two inner jobs ("sessions"). Six busy loops
(`powershell -Command "while($true){}"`) per session. Every process was assigned to the outer job
first, then to its still empty inner job, both with `AssignProcessToJobObject`; all calls succeeded.
The outer job then got `JobObjectCpuRateControlInformation` with
`ENABLE | HARD_CAP` and a rate in hundredths of a percent, while the loops ran. CPU time from
`JobObjectBasicAccountingInformation`, over 4 s each, as a share of all processors.

```
cpus 24
no limit: shared 44,8 % | session 22,5 % | session 22,3 %
cap 25: shared 22,9 % | session 10,9 % | session 12,0 %
cap 10: shared 10,4 % | session 5,4 % | session 5,0 %
off again: shared 29,5 % | session 15,0 % | session 14,5 %
```

"Off again" (`ControlFlags = 0`) was measured while another build took much of the computer.

The unit tests in `src-tauri/src/proctree.rs` repeat this with two loops and check in addition:

- Closing the outer job ends no process; closing an inner job with `KILL_ON_JOB_CLOSE` does.
- `CREATE_BREAKAWAY_FROM_JOB` is refused with error 5 while the inner job does not allow it, although
  the outer one does. Where both allow it, the new process is in neither job.

## Programs that start in a job of their own

Same computer, the same calls in the same order, with PowerShell and Python from the Microsoft Store:

| Case | Result |
| --- | --- |
| `cmd` joins the outer job, then Store `pwsh` | refused with error 5 |
| all ended, outer job empty, Store `pwsh` again | still refused with error 5 |
| Store `pwsh` joins first, then Store `python` (another package) | the second refused with error 5 |
| a program in a foreign job A joins first, then `cmd` | `cmd` is a member of A too; `TerminateJobObject(A)` ended `cmd` |
| Store `pwsh` in a job of its own with a rate of 1 % | from 0.98 to 0.3 processors (target 0.24) |

`GetPackageFullName` tells them apart: no package for `cmd`, one for Store `pwsh`.
