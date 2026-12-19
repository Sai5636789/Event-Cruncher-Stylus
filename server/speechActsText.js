function speechActsText(snapshot) {
    return snapshot.lines.map(line => `${line.speaker}: ${line.text}`).join('\n');
}
module.exports = { speechActsText };
