A runbook view from `inf:settings:runbooks:get`, `inf:settings:runbooks:set` and `inf:settings:runbooks:copy` may carry an optional `roles`: the sides whose built-in rules the runbook replaces, and whether it serves, is off, is held by the runbooks the policy keeps on, or cannot be read.
`inf:settings:runbooks:set` refuses turning on a second runbook with roles while another serves, in words naming the one that serves.
An older side reads no `roles` and shows the row as before.
