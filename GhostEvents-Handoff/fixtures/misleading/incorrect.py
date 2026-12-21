def pages(items, size):
    return items // size + (1 if items > size and items % size else 0)
