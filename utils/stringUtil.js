export function shortenHash(hash) {
    return shorten(hash, 4);
}

function shorten(value, length) {
    if (typeof value !== 'string') return '';
    return value.length > length * 2 ? `${value.slice(0, length)}...${value.slice(-length)}` : value;
}

export function shortenAddress(address) {
    if (isFeePoolAddress(address)) return 'Fee Pool';
    if (!isCopyableAddress(address)) return address;
    return shorten(address, 4);
}

export function isFeePoolAddress(address) {
    return address === 'RQ55dLQ7uGnLx8scXfkaFV6QS6qVBGyxAG';
}

export function isCopyableAddress(address) {
    return typeof address === 'string' && address.length > 0
        && address !== 'Block reward' && address !== 'Address unavailable';
}

export function convertToAxisString(value) {
    value = parseInt(value);
    const valueLength = value.toString().length;
    let convertString = value;

    if(valueLength < 4){
        return  value.toString();
    }
    if (valueLength === 4) {
        convertString = value.toString().substring(0, 1) + "K";
    }
    if (valueLength === 5) {
        convertString = value.toString().substring(0, 2) + "K";
    }
    if (valueLength === 6) {
        convertString = value.toString().substring(0, 3) + "K";
    }
    if (valueLength === 7) {
        convertString = value.toString().substring(0, 1) + "." + value.toString().substring(1, 2) + "M";
    }
    if (valueLength === 8) {
        convertString = value.toString().substring(0, 2) + "." + value.toString().substring(2, 3) + "M";
    }
    if (valueLength === 9) {
        convertString = value.toString().substring(0, 3) + "M";
    }
    if (valueLength === 10) {
        convertString = value.toString().substring(0, 1) + "." + value.toString().substring(1, 2) + "B";
    }
    if (valueLength === 11) {
        convertString = value.toString().substring(0, 2) + "." + value.toString().substring(2, 3) + "B";
    }
    if (valueLength === 12) {
        convertString = value.toString().substring(0, 3) + "B";
    }

    return convertString;
}

export function convertCurrencyVolumeFromBitcoinToDollars(volume, bitcoin) {
    // (Math.round(reservesCurrency.reserves * 4 * 100) / 100).toLocaleString();
    return ( Math.round( Number(volume) * Number(bitcoin.replace(',', '') *100) / 100)).toLocaleString();
}