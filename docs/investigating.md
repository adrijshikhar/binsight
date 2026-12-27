# Investigating a binlog

[Back to Binsight](../README.md) · [Get the sample](installation.md#try-the-samples)

Open `mysql-8.0-full-metadata.binlog` from [samples](../samples/). Its 43 events share a timestamp. Use byte positions to tell them apart.

## Start with a finding

**Overview** shows event sizes in file order. In the sample, the largest event is a `CREATE TABLE` at position 463. The high-severity finding points to a much smaller event at **5212**. Open it to see `TRUNCATE TABLE types_all`.

![Overview showing four schema findings and event sizes in file order](screenshots/overview-dark.png)

**Anomalies** lists findings for the selected file. The defaults flag transactions at 1 GiB, 100,000 changed rows, or 60 seconds, and individual row events at 50,000 rows. Change these thresholds in **Settings > Anomalies**. Additional checks cover incomplete or rolled-back transactions, schema changes, cascade risk, and 32-bit position wrap.

## Compare the decoders

Open **Diff** at position **5212**. With [mysqlbinlog installed](installation.md#try-the-samples), the sample below shows an extra `# End of log file` in one decoder's output. Compare the highlighted text before treating a difference as a change to the SQL itself. Output can vary by decoder version.

![Diff highlighting the extra mysqlbinlog footer alongside matching SQL](screenshots/diff-dark.png)

## Check the row before the table was truncated

1. In **Events**, choose **Jump to position** and enter `4791`. In **Grouped** mode the update belongs to transaction 8.
2. In **Details**, compare the **Before** and **After** columns. For `id = 11`, `dec_num` changed from `NULL` to `"0.0000"`.
3. Open **Hex** to check the event header and byte offsets. **Raw JSON** shows the decoded response. Copy the original JSON when exact large integers matter.
4. Use **Transactions** to isolate a transaction, **Tables** to inspect column metadata, and **Schema / DDL** to trace table changes.

Press `?` for shortcuts and help with paging or missing results. Customize bindings in **Settings > Keyboard shortcuts**. Choose **Settings > Display** for theme, density, pagination, and timezone.

## Share an investigation

The URL records the file ID, filters, and selected position. It refers to the current local index. For someone using a separate copy, share the binlog filename and physical byte position. Review SQL and row values for sensitive data before sharing captures or exports.
